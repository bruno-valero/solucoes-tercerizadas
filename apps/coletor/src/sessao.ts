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
 * Política (tabela completa no README do coletor):
 * - token válido → usa; perto de vencer → renova (proativo, `garantir`); vencido → renova;
 * - uma renovação por vez: pedidos simultâneos esperam a mesma promessa;
 * - renovação: só 401 ou código `sessao_invalida`/`token_*` apagam a sessão e levam a login; 403 →
 *   conta (espera, cookie mantido); qualquer outra resposta → `ErroPortal`, cookie mantido;
 * - login classificado pelo CÓDIGO antes do status (o status do real é hipótese):
 *   `limite_excedido` → bloqueio com backoff; `acesso_expirado`/`conta_nao_ativada` → espera com
 *   adiamento escalonado; só `credenciais_invalidas` explícito → parado; o resto → `ErroPortal`;
 * - espaçamento mínimo entre logins: antes de CADA login grava `login_bloqueado_ate` = agora +
 *   60 s × 2^(falhas seguidas), teto de 15 min, zerado no sucesso. Um reinício não permite rajada;
 * - orçamento (N por hora) conta só as tentativas que a APLICAÇÃO respondeu (JSON); falha de rede,
 *   timeout, 5xx ou HTML de proxy não gastam orçamento (mas respeitam o espaçamento);
 * - `expira_em` é gravado no relógio LOCAL: `expira_em` do portal − `Date` do portal + agora. Assim
 *   um relógio do portal adiantado ou atrasado não faz o coletor renovar cedo ou tarde demais;
 * - antes de cada login e renovação, `antesDeAutenticar` (o coletor confere o advisory lock).
 */
import type { Conexao } from "@rotacerta/banco";
import { RespostaSessao } from "@rotacerta/contratos";
import { codigoErro, ErroConta, ErroCredenciais, ErroEncerrando, ErroLoginBloqueado, ErroPortal } from "./erros.ts";
import { registrarAlerta } from "./estado.ts";
import { retryAfterMs, type ClientePortal, type RespostaPortal } from "./http.ts";
import type { Log } from "./log.ts";
import type { Telemetria } from "./telemetria.ts";
import { duracao, hora } from "./tempo.ts";

export interface OpcoesSessao {
  login: string;
  senha: string;
  /** Orçamento de logins por hora (janela deslizante; só tentativas respondidas pela aplicação). Padrão 5. */
  loginsPorHora?: number;
  /** Renova quando faltar menos que isto (limitado a 1/3 da validade do token). Padrão 60 s. */
  margemRenovacaoMs?: number;
  /** Espaçamento mínimo entre logins; dobra a cada falha seguida. Padrão 60 s. */
  espacamentoLoginMs?: number;
  /** Teto do espaçamento. Padrão 15 min. */
  espacamentoTetoMs?: number;
  /** Primeiro adiamento após `limite_excedido` sem `Retry-After`; dobra a cada repetição. Padrão 5 min. */
  bloqueioBaseMs?: number;
  /** Teto dos adiamentos de limite e de conta. Padrão 60 min. */
  bloqueioTetoMs?: number;
  /** Primeiro adiamento depois de a conta recusar o login; dobra até o teto. Padrão 90 s. */
  adiamentoContaMs?: number;
  /** Prazo do login e da renovação. Padrão 30 s. */
  timeoutAuthMs?: number;
  /** Chamado antes de cada login e renovação (o coletor confere o advisory lock). */
  antesDeAutenticar?: () => Promise<void>;
  /** Chamado depois de cada login ou renovação bem-sucedidos (o coletor grava a identidade). */
  aoAutenticar?: () => Promise<void>;
}

interface Estado {
  cookie: string | null;
  cookieExpiraEm: number | null;
  token: string | null;
  expiraEm: number | null;
  bloqueadoAte: number | null;
}

const HORA_MS = 3_600_000;
const CODIGOS_SESSAO_MORTA = new Set(["sessao_invalida", "token_expirado", "token_invalido"]);
const CODIGOS_CONTA = new Set(["acesso_expirado", "conta_nao_ativada"]);

type Opcoes = Required<Omit<OpcoesSessao, "antesDeAutenticar" | "aoAutenticar">> & Pick<OpcoesSessao, "antesDeAutenticar" | "aoAutenticar">;

export class Sessao {
  readonly #sql: Conexao;
  readonly #cliente: ClientePortal;
  readonly #log: Log;
  readonly #telemetria: Telemetria;
  readonly #o: Opcoes;
  #estado: Estado = { cookie: null, cookieExpiraEm: null, token: null, expiraEm: null, bloqueadoAte: null };
  /** Último cookie que o banco confirmou ter gravado (para conciliar depois de perder o lock). */
  #cookieNoBanco: string | null = null;
  #emAndamento: Promise<string> | null = null;
  #loginsRecentes: number[] = [];
  #falhasLogin = 0;
  #bloqueiosSeguidos = 0;
  #recusasConta = 0;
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
      espacamentoLoginMs: 60_000,
      espacamentoTetoMs: 15 * 60_000,
      bloqueioBaseMs: 5 * 60_000,
      bloqueioTetoMs: 60 * 60_000,
      adiamentoContaMs: 90_000,
      timeoutAuthMs: 30_000,
      ...opcoes,
    };
    log.proteger(opcoes.senha, true);
  }

  /** Tentativas respondidas pela aplicação na última hora (as que contam no orçamento). */
  get loginsNaHora(): number {
    const agora = Date.now();
    return this.#loginsRecentes.filter((t) => agora - t < HORA_MS).length;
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
    this.#cookieNoBanco = l.cookie_rt;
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

  /**
   * Depois de readquirir o advisory lock (a conexão com o banco caiu): se o banco ainda tem o
   * último cookie que confirmamos, a memória é a versão mais nova (uma gravação pode ter falhado
   * enquanto o banco estava fora) e é regravada. Se o banco tem outro cookie, outro coletor
   * renovou nesse meio tempo: a memória está velha e a sessão é relida do banco.
   */
  async conciliarAposLock(): Promise<void> {
    const [l] = await this.#sql<{ cookie_rt: string | null }[]>`select cookie_rt from sessao_portal where id = 1`;
    const noBanco = l?.cookie_rt ?? null;
    if (noBanco === this.#estado.cookie) return;
    if (noBanco === this.#cookieNoBanco) {
      await this.#gravarCookieNoBanco();
      if (this.#estado.token && this.#estado.expiraEm) await this.#gravarTokenNoBanco();
      this.#log("sessao", "lock readquirido: a sessão em memória era mais nova que a do banco e foi regravada");
    } else {
      this.#log("sessao", "lock readquirido: outro processo trocou a sessão no banco; relendo-a");
      await this.carregar();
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

  /**
   * O portal recusou `tokenUsado` (401): esquece-o, para o próximo `token()` renovar. Se o token
   * atual já é outro (renovado enquanto a requisição viajava), não há o que esquecer.
   */
  invalidarToken(tokenUsado?: string): void {
    if (tokenUsado !== undefined && this.#estado.token !== tokenUsado) return;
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

  /** `true` = renovou. `false` = a sessão morreu (precisa de login). Outras falhas: lança, cookie mantido. */
  async #renovar(): Promise<boolean> {
    await this.#o.antesDeAutenticar?.();
    if (!this.#cookieValido()) return false; // a conciliação do lock pode ter trocado a sessão
    const r = await this.#cliente.requisitar({
      rota: "renovar",
      metodo: "POST",
      caminho: "/auth/renovar",
      cookie: () => this.#estado.cookie,
      aoReceberCookie: (valor, maxAgeS) => this.#gravarCookie(valor, maxAgeS),
      timeoutMs: this.#o.timeoutAuthMs,
    });
    const codigo = codigoErro(r.corpo) ?? "";
    if (r.status === 200) {
      await this.#gravarToken(r, "renovar");
      this.#telemetria.incrementar("renovacoes");
      if (!r.trouxeCookie) await this.#avisarSemCookie("renovar");
      this.#log("sessao", `token renovado (${r.trouxeCookie ? "cookie trocado e regravado" : "sem cookie novo"}; válido por ${duracao(this.#ttlMs)})`);
      await this.#o.aoAutenticar?.();
      return true;
    }
    if (r.status === 403) {
      // Hipótese (o real nunca foi visto assim): a conta encerrada barraria também a renovação.
      // O cookie é mantido: a conta pode voltar.
      throw new ErroConta(codigo || "proibido", `renovação recusada pela conta (403 ${codigo})`);
    }
    if (r.status === 401 || CODIGOS_SESSAO_MORTA.has(codigo)) {
      this.#log("sessao", `renovação recusada (${r.status} ${codigo}): a sessão foi perdida; será preciso um login`);
      await this.#limpar();
      return false;
    }
    // 400, 404, 3xx, 409, 2xx ≠ 200...: não é prova de sessão morta. Mantém o cookie e tenta depois.
    throw new ErroPortal("renovar", "http", `renovação respondeu ${r.status} ${codigo || "sem código"}; cookie mantido`, r.status);
  }

  #espacamento(falhas: number): number {
    return Math.min(this.#o.espacamentoTetoMs, this.#o.espacamentoLoginMs * 2 ** Math.max(0, falhas - 1));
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
    await this.#o.antesDeAutenticar?.();

    // Espaçamento mínimo, gravado ANTES de enviar: se o processo cair no meio, o reinício o respeita.
    await this.#definirBloqueio(Date.now() + this.#espacamento(this.#falhasLogin + 1), "espaçamento mínimo entre logins");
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
    this.#log("sessao", `login nº ${total} (${this.#loginsRecentes.length} de ${this.#o.loginsPorHora} na última hora antes deste)`);

    let r: RespostaPortal;
    try {
      r = await this.#cliente.requisitar({
        rota: "login",
        metodo: "POST",
        caminho: "/auth/sessao",
        corpo: { login: this.#o.login, senha: this.#o.senha },
        // Repetir um login é gastar o limite de login: nenhuma retentativa aqui; o laço decide.
        tentativas: 1,
        repetir429: false,
        timeoutMs: this.#o.timeoutAuthMs,
        aoReceberCookie: (valor, maxAgeS) => this.#gravarCookie(valor, maxAgeS),
      });
    } catch (e) {
      if (e instanceof ErroEncerrando) throw e;
      // Sem resposta da aplicação (rede, timeout, 5xx, HTML): não gasta orçamento; respeita o espaçamento.
      // Corpo 2xx truncado é resposta da aplicação: conta.
      if (e instanceof ErroPortal && e.tipo === "json_invalido") this.#loginsRecentes.push(agora);
      this.#falhasLogin++;
      await this.#falhaGenerica(`login sem resposta da aplicação (${e instanceof ErroPortal ? e.tipo : "erro"})`);
      throw e;
    }
    const codigo = codigoErro(r.corpo) ?? "";
    // Resposta JSON = a aplicação respondeu: conta no orçamento. HTML de proxy não conta.
    if (typeof r.corpo === "object" && r.corpo !== null) this.#loginsRecentes.push(agora);

    if (r.status === 200 && !codigo) {
      await this.#gravarToken(r, "login");
      this.#falhasLogin = 0;
      this.#bloqueiosSeguidos = 0;
      this.#recusasConta = 0;
      await this.#definirBloqueio(null, "");
      if (!r.trouxeCookie) await this.#avisarSemCookie("login");
      this.#log("sessao", `login ok (token válido por ${duracao(this.#ttlMs)}; liberado=${String(this.liberado)})`);
      await this.#o.aoAutenticar?.();
      return this.#estado.token!;
    }

    this.#falhasLogin++;
    if (codigo === "limite_excedido" || r.status === 429) {
      this.#bloqueiosSeguidos++;
      // Retry-After em segundos ou data HTTP (mesmo leitor do 429 das rotas de dados).
      const ra = retryAfterMs(r.cabecalhos);
      const ms = Math.min(this.#o.bloqueioTetoMs, ra ? ra.ms : this.#o.bloqueioBaseMs * 2 ** (this.#bloqueiosSeguidos - 1));
      const ate = Date.now() + Math.max(ms, this.#espacamento(this.#falhasLogin));
      await this.#definirBloqueio(ate, `${r.status} ${codigo || "limite"} no login`);
      this.#log("sessao", `login recusado por limite (${r.status} ${codigo}): próximo login só às ${hora(ate)} (${duracao(ate - Date.now())})`);
      throw new ErroLoginBloqueado(new Date(ate), this.#causaBloqueio);
    }
    if (CODIGOS_CONTA.has(codigo) || (r.status === 403 && codigo)) {
      this.#recusasConta++;
      const ms = Math.min(this.#o.bloqueioTetoMs, this.#o.adiamentoContaMs * 2 ** (this.#recusasConta - 1));
      const ate = Date.now() + ms;
      await this.#definirBloqueio(ate, `conta recusada no login: ${codigo}`);
      this.#log("sessao", `login recusado pela conta (${r.status} ${codigo}): próximo login não antes de ${hora(ate)}`);
      throw new ErroConta(codigo, `login recusado (${r.status} ${codigo})`);
    }
    if (codigo === "credenciais_invalidas") {
      await this.#falhaGenerica("credenciais recusadas");
      throw new ErroCredenciais();
    }
    // 401 sem código (HTML de proxy), outro status, 200 com código: nunca "parado"; espaçamento e nova tentativa.
    await this.#falhaGenerica(`login respondeu ${r.status} ${codigo || "sem código"}`);
    throw new ErroPortal("login", "http", `login respondeu ${r.status} ${codigo || "sem código"}`, r.status);
  }

  /** Falha sem classificação própria: espaçamento que dobra a cada falha seguida (teto 15 min). */
  async #falhaGenerica(causa: string): Promise<void> {
    const ms = this.#espacamento(this.#falhasLogin);
    await this.#definirBloqueio(Date.now() + ms, causa);
    this.#log("sessao", `${causa}: próximo login não antes de ${hora(Date.now() + ms)} (${duracao(ms)})`);
  }

  async #avisarSemCookie(rota: "login" | "renovar"): Promise<void> {
    this.#log("sessao", `aviso: ${rota} respondeu 200 sem o cookie rc_rt; a próxima renovação pode falhar`);
    await registrarAlerta(this.#sql, `${rota}_sem_cookie`, "sessao", { rota }).catch((e: unknown) =>
      this.#log("banco", `não consegui registrar o alerta: ${(e as Error).message}`),
    );
  }

  async #gravarCookie(valor: string, maxAgeS: number | null): Promise<void> {
    this.#log.proteger(valor);
    this.#estado.cookie = valor;
    this.#estado.cookieExpiraEm = maxAgeS === null ? null : Date.now() + maxAgeS * 1000;
    await this.#gravarCookieNoBanco();
  }

  async #gravarCookieNoBanco(): Promise<void> {
    const { cookie, cookieExpiraEm } = this.#estado;
    try {
      await this.#sql`
        update sessao_portal set cookie_rt = ${cookie},
          cookie_expira_em = ${cookieExpiraEm === null ? null : new Date(cookieExpiraEm)},
          atualizado_em = now()
        where id = 1`;
      this.#cookieNoBanco = cookie;
    } catch (e) {
      // O cookie novo fica pelo menos na memória; ao readquirir o lock, `conciliarAposLock` o regrava.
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
    await this.#gravarTokenNoBanco();
  }

  async #gravarTokenNoBanco(): Promise<void> {
    try {
      await this.#sql`
        update sessao_portal set access_token = ${this.#estado.token},
          expira_em = ${this.#estado.expiraEm === null ? null : new Date(this.#estado.expiraEm)}, atualizado_em = now()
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
      this.#cookieNoBanco = null;
    } catch (e) {
      this.#log("banco", `não consegui limpar a sessão: ${(e as Error).message}`);
    }
  }
}
