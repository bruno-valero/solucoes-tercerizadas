/**
 * Sessão com o portal, persistida em `sessao_portal` (linha única) para que reinícios não gastem login.
 *
 * Fatos do portal (docs/plano/portal.md):
 * - login `POST /auth/sessao` → JWT de ~3–4 min + cookie `rc_rt` (8 h);
 * - `POST /auth/renovar` usa o cookie, funciona com o token vencido, e TROCA o cookie, invalidando o
 *   anterior. Por isso o cookie novo é gravado no banco assim que os cabeçalhos chegam, antes de o
 *   token ser usado (e antes até de ler o corpo; ver `http.ts`);
 * - o login tem limite próprio (`limite_excedido`).
 *
 * Política:
 * - token válido → usa; perto de vencer → renova (proativo, `garantir`); vencido → renova;
 * - uma renovação por vez: pedidos simultâneos esperam a mesma promessa;
 * - renovação recusada (401/400) → a sessão morreu → login. Renovação que falhou por rede/5xx NÃO
 *   vira login (o cookie provavelmente ainda vale; o login gastaria orçamento à toa);
 * - login com orçamento (N por hora) e contador (`logins_total`); `limite_excedido` → `login_bloqueado_ate`
 *   com backoff (Retry-After, se vier), persistido; conta recusada (acesso_expirado, conta_nao_ativada)
 *   também adia o próximo login (login raro no modo de espera);
 * - `expira_em` é gravado no relógio LOCAL: `expira_em` do portal − `Date` do portal + agora. Assim
 *   um relógio do portal adiantado ou atrasado não faz o coletor renovar cedo ou tarde demais.
 */
import type { Conexao } from "@rotacerta/banco";
import { RespostaSessao } from "@rotacerta/contratos";
import { codigoErro, ErroConta, ErroCredenciais, ErroLoginBloqueado, ErroPortal } from "./erros.ts";
import type { ClientePortal, RespostaPortal } from "./http.ts";
import type { Log } from "./log.ts";
import type { Telemetria } from "./telemetria.ts";
import { duracao, hora } from "./tempo.ts";

export interface OpcoesSessao {
  login: string;
  senha: string;
  /** Orçamento de logins por hora (janela deslizante). Padrão 5. */
  loginsPorHora?: number;
  /** Renova quando faltar menos que isto (limitado a 1/3 da validade do token). Padrão 60 s. */
  margemRenovacaoMs?: number;
  /** Primeiro adiamento após `limite_excedido` sem `Retry-After`; dobra a cada repetição. Padrão 5 min. */
  bloqueioBaseMs?: number;
  /** Teto do adiamento. Padrão 60 min. */
  bloqueioTetoMs?: number;
  /** Adiamento do login depois de a conta ser recusada (acesso_expirado, conta_nao_ativada). Padrão 10 min. */
  adiamentoContaMs?: number;
}

interface Estado {
  cookie: string | null;
  cookieExpiraEm: number | null;
  token: string | null;
  expiraEm: number | null;
  bloqueadoAte: number | null;
}

const HORA_MS = 3_600_000;

export class Sessao {
  readonly #sql: Conexao;
  readonly #cliente: ClientePortal;
  readonly #log: Log;
  readonly #telemetria: Telemetria;
  readonly #o: Required<OpcoesSessao>;
  #estado: Estado = { cookie: null, cookieExpiraEm: null, token: null, expiraEm: null, bloqueadoAte: null };
  #emAndamento: Promise<string> | null = null;
  #loginsRecentes: number[] = [];
  #bloqueiosSeguidos = 0;
  #causaBloqueio = "bloqueio gravado no banco por uma execução anterior";
  #ttlMs = 180_000;
  /** `liberado` informado no último login ou renovação. */
  liberado: boolean | null = null;

  constructor(sql: Conexao, cliente: ClientePortal, log: Log, telemetria: Telemetria, opcoes: OpcoesSessao) {
    this.#sql = sql;
    this.#cliente = cliente;
    this.#log = log;
    this.#telemetria = telemetria;
    this.#o = {
      loginsPorHora: 5,
      margemRenovacaoMs: 60_000,
      bloqueioBaseMs: 5 * 60_000,
      bloqueioTetoMs: 60 * 60_000,
      adiamentoContaMs: 10 * 60_000,
      ...opcoes,
    };
    log.proteger(opcoes.senha, true);
  }

  /** Lê a sessão salva. Um reinício com sessão válida não gasta login. */
  async carregar(): Promise<void> {
    const [l] = await this.#sql<
      {
        cookie_rt: string | null;
        cookie_expira_em: Date | null;
        access_token: string | null;
        expira_em: Date | null;
        login_bloqueado_ate: Date | null;
        ultimo_login_em: Date | null;
        logins_total: number;
      }[]
    >`select cookie_rt, cookie_expira_em, access_token, expira_em, login_bloqueado_ate, ultimo_login_em, logins_total
      from sessao_portal where id = 1`;
    if (!l) return;
    this.#estado = {
      cookie: l.cookie_rt,
      cookieExpiraEm: l.cookie_expira_em?.getTime() ?? null,
      token: l.access_token,
      expiraEm: l.expira_em?.getTime() ?? null,
      bloqueadoAte: l.login_bloqueado_ate?.getTime() ?? null,
    };
    this.#log.proteger(l.cookie_rt);
    this.#log.proteger(l.access_token);
    // O último login conta no orçamento da hora corrente, mesmo vindo de outra execução.
    if (l.ultimo_login_em && Date.now() - l.ultimo_login_em.getTime() < HORA_MS) {
      this.#loginsRecentes.push(l.ultimo_login_em.getTime());
    }
    const agora = Date.now();
    if (this.#tokenValido(5_000)) {
      this.#log("sessao", `sessão salva reaproveitada (token válido por mais ${duracao(this.#estado.expiraEm! - agora)}; ${l.logins_total} login(s) até hoje)`);
    } else if (this.#cookieValido()) {
      this.#log("sessao", `sessão salva encontrada: token vencido, cookie de renovação válido (sem novo login)`);
    } else {
      this.#log("sessao", `nenhuma sessão salva utilizável: o próximo passo é um login`);
    }
    if (this.#estado.bloqueadoAte && this.#estado.bloqueadoAte > agora) {
      this.#log("sessao", `login bloqueado até ${hora(this.#estado.bloqueadoAte)} (gravado por uma execução anterior)`);
    }
  }

  #tokenValido(margemMs: number): boolean {
    const { token, expiraEm } = this.#estado;
    return token !== null && expiraEm !== null && expiraEm - Date.now() > margemMs;
  }

  #cookieValido(): boolean {
    const { cookie, cookieExpiraEm } = this.#estado;
    return cookie !== null && (cookieExpiraEm === null || cookieExpiraEm - Date.now() > 5_000);
  }

  get #margemProativaMs(): number {
    return Math.min(this.#o.margemRenovacaoMs, this.#ttlMs / 3);
  }

  /** Token pronto para usar (renova ou faz login se preciso). */
  async token(): Promise<string> {
    if (this.#tokenValido(5_000)) return this.#estado.token!;
    return this.#exclusivo(5_000);
  }

  /** Renovação proativa: renova se faltar menos que a margem. Chamado pelo laço do coletor. */
  async garantir(): Promise<void> {
    if (this.#tokenValido(this.#margemProativaMs)) return;
    await this.#exclusivo(this.#margemProativaMs);
  }

  /** O portal recusou o token (401): esquece-o, para o próximo `token()` renovar. */
  invalidarToken(): void {
    this.#estado.token = null;
    this.#estado.expiraEm = null;
  }

  /** Uma renovação (ou login) por vez; quem chega durante uma espera a mesma promessa. */
  #exclusivo(margemMs: number): Promise<string> {
    this.#emAndamento ??= this.#obterNovo(margemMs).finally(() => {
      this.#emAndamento = null;
    });
    return this.#emAndamento;
  }

  async #obterNovo(margemMs: number): Promise<string> {
    if (this.#tokenValido(margemMs)) return this.#estado.token!;
    if (this.#cookieValido()) {
      const ok = await this.#renovar();
      if (ok) return this.#estado.token!;
    }
    return this.#login();
  }

  /** `true` = renovou. `false` = a sessão morreu (precisa de login). Rede/5xx: lança `ErroPortal`. */
  async #renovar(): Promise<boolean> {
    let cookieTrocado = false;
    const r = await this.#cliente.requisitar({
      rota: "renovar",
      metodo: "POST",
      caminho: "/auth/renovar",
      cookie: () => this.#estado.cookie,
      aoReceberCookie: async (valor, maxAgeS) => {
        cookieTrocado = true;
        await this.#gravarCookie(valor, maxAgeS);
      },
    });
    if (r.status === 200) {
      await this.#gravarToken(r, "renovar");
      this.#telemetria.incrementar("renovacoes");
      this.#log(
        "sessao",
        `token renovado (${cookieTrocado ? "cookie trocado e regravado" : "ATENÇÃO: o portal não trocou o cookie"}; válido por ${duracao(this.#ttlMs)})`,
      );
      return true;
    }
    const codigo = codigoErro(r.corpo) ?? "";
    if (r.status === 403) {
      // Hipótese (o real nunca foi visto assim): a conta encerrada barraria também a renovação.
      // O cookie é mantido: a conta pode voltar.
      throw new ErroConta(codigo || "proibido", `renovação recusada pela conta (403 ${codigo})`);
    }
    this.#log("sessao", `renovação recusada (${r.status} ${codigo}): a sessão foi perdida; será preciso um login`);
    await this.#limpar();
    return false;
  }

  async #login(): Promise<string> {
    const agora = Date.now();
    const { bloqueadoAte } = this.#estado;
    if (bloqueadoAte !== null && bloqueadoAte > agora) {
      throw new ErroLoginBloqueado(new Date(bloqueadoAte), this.#causaBloqueio);
    }
    this.#loginsRecentes = this.#loginsRecentes.filter((t) => agora - t < HORA_MS);
    if (this.#loginsRecentes.length >= this.#o.loginsPorHora) {
      const ate = new Date(this.#loginsRecentes[0]! + HORA_MS);
      throw new ErroLoginBloqueado(ate, `orçamento de ${this.#o.loginsPorHora} logins por hora esgotado`);
    }
    this.#loginsRecentes.push(agora);
    // Conta a tentativa ANTES de enviá-la: se o processo cair no meio, ela já está no orçamento.
    let total = 0;
    try {
      const [l] = await this.#sql<{ logins_total: number }[]>`
        update sessao_portal set logins_total = logins_total + 1, ultimo_login_em = now(), atualizado_em = now()
        where id = 1 returning logins_total`;
      total = l?.logins_total ?? 0;
    } catch (e) {
      this.#log("banco", `não consegui contar o login: ${(e as Error).message}`);
    }
    this.#telemetria.incrementar("logins");
    this.#log("sessao", `login nº ${total} (${this.#loginsRecentes.length} de ${this.#o.loginsPorHora} na última hora)`);

    const r = await this.#cliente.requisitar({
      rota: "login",
      metodo: "POST",
      caminho: "/auth/sessao",
      corpo: { login: this.#o.login, senha: this.#o.senha },
      // Repetir um login é gastar o limite de login: nenhuma retentativa aqui; o laço decide.
      tentativas: 1,
      repetir429: false,
      aoReceberCookie: (valor, maxAgeS) => this.#gravarCookie(valor, maxAgeS),
    });
    const codigo = codigoErro(r.corpo) ?? "";

    if (r.status === 200) {
      await this.#gravarToken(r, "login");
      this.#bloqueiosSeguidos = 0;
      await this.#definirBloqueio(null, "");
      this.#log("sessao", `login ok (token válido por ${duracao(this.#ttlMs)}; liberado=${String(this.liberado)})`);
      return this.#estado.token!;
    }
    if (r.status === 429) {
      this.#bloqueiosSeguidos++;
      const ra = Number(r.cabecalhos.get("retry-after"));
      const ms =
        Number.isFinite(ra) && ra > 0
          ? Math.min(this.#o.bloqueioTetoMs, ra * 1000)
          : Math.min(this.#o.bloqueioTetoMs, this.#o.bloqueioBaseMs * 2 ** (this.#bloqueiosSeguidos - 1));
      const ate = Date.now() + ms;
      await this.#definirBloqueio(ate, `429 ${codigo || "limite"} no login`);
      this.#log("sessao", `login recusado por limite (429 ${codigo}): próximo login só às ${hora(ate)} (${duracao(ms)})`);
      throw new ErroLoginBloqueado(new Date(ate), this.#causaBloqueio);
    }
    if (r.status === 401 && (codigo === "credenciais_invalidas" || codigo === "")) {
      throw new ErroCredenciais();
    }
    if (r.status === 403) {
      const ate = Date.now() + this.#o.adiamentoContaMs;
      await this.#definirBloqueio(ate, `conta recusada no login: ${codigo}`);
      this.#log("sessao", `login recusado pela conta (403 ${codigo}): próximo login não antes de ${hora(ate)}`);
      throw new ErroConta(codigo || "proibido", `login recusado (403 ${codigo})`);
    }
    throw new ErroPortal("login", "http", `login respondeu ${r.status} ${codigo}`.trim(), r.status);
  }

  async #gravarCookie(valor: string, maxAgeS: number | null): Promise<void> {
    this.#log.proteger(valor);
    this.#estado.cookie = valor;
    this.#estado.cookieExpiraEm = maxAgeS === null ? null : Date.now() + maxAgeS * 1000;
    try {
      await this.#sql`
        update sessao_portal set cookie_rt = ${valor},
          cookie_expira_em = ${this.#estado.cookieExpiraEm === null ? null : new Date(this.#estado.cookieExpiraEm)},
          atualizado_em = now()
        where id = 1`;
    } catch (e) {
      // O cookie novo fica pelo menos na memória; se o processo cair agora, o próximo início faz login.
      this.#log("banco", `não consegui gravar o cookie novo: ${(e as Error).message}`);
    }
  }

  async #gravarToken(r: RespostaPortal, rota: "login" | "renovar"): Promise<void> {
    const p = RespostaSessao.safeParse(r.corpo);
    if (!p.success) throw new ErroPortal(rota, "envelope", `${rota}: resposta fora do contrato (${p.error.issues[0]?.path.join(".") ?? "?"})`);
    const expiraPortal = Date.parse(p.data.expira_em);
    let ttl = expiraPortal - (r.dataPortalMs ?? r.recebidaEmMs);
    if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 24 * HORA_MS) ttl = 30_000; // desconfiado: renova logo
    this.#ttlMs = ttl;
    this.#log.proteger(p.data.access_token);
    this.#estado.token = p.data.access_token;
    this.#estado.expiraEm = r.recebidaEmMs + ttl;
    this.liberado = p.data.liberado;
    try {
      await this.#sql`
        update sessao_portal set access_token = ${p.data.access_token}, expira_em = ${new Date(this.#estado.expiraEm)},
          atualizado_em = now()
        where id = 1`;
    } catch (e) {
      this.#log("banco", `não consegui gravar o token: ${(e as Error).message}`);
    }
  }

  async #definirBloqueio(ate: number | null, causa: string): Promise<void> {
    if (ate === null && this.#estado.bloqueadoAte === null) return;
    this.#estado.bloqueadoAte = ate;
    if (causa) this.#causaBloqueio = causa;
    try {
      await this.#sql`update sessao_portal set login_bloqueado_ate = ${ate === null ? null : new Date(ate)}, atualizado_em = now() where id = 1`;
    } catch (e) {
      this.#log("banco", `não consegui gravar o bloqueio de login: ${(e as Error).message}`);
    }
  }

  async #limpar(): Promise<void> {
    this.#estado = { ...this.#estado, cookie: null, cookieExpiraEm: null, token: null, expiraEm: null };
    try {
      await this.#sql`
        update sessao_portal set cookie_rt = null, cookie_expira_em = null, access_token = null, expira_em = null,
          atualizado_em = now()
        where id = 1`;
    } catch (e) {
      this.#log("banco", `não consegui limpar a sessão: ${(e as Error).message}`);
    }
  }
}
