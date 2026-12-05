/**
 * Sessões: o token de acesso (JWT HS256, curto) e o cookie de renovação `rc_rt` (8 h), com a regra
 * validada no portal real: cada renovação troca o cookie e invalida o anterior; um segundo login
 * não derruba a sessão anterior.
 *
 * Validade do cookie (`expiracaoCookie`; o portal real não revela qual das duas vale):
 * - `deslizante` (padrão): as 8 h contam a partir da emissão do cookie, ou seja, do login ou da
 *   última renovação. Quem renova sempre nunca é expulso;
 * - `absoluta`: as 8 h contam a partir do login. Renovar não estende a sessão, e o `Max-Age` do
 *   cookie novo é só o que resta.
 *
 * Tempo: a validade usa o relógio do protocolo (`agora`). O JWT leva `iat`/`exp` na linha do tempo
 * dos dados (`agoraSim`, a do cabeçalho `Date`) e, assinado junto, `pexp` com o vencimento no
 * relógio do protocolo, que é o que `verificar` confere.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface OpcoesSessoes {
  /** Validade do token de acesso, em ms. Padrão: 3 minutos. */
  ttlTokenMs: number;
  /** Validade do cookie de renovação, em ms. Padrão: 8 horas. */
  ttlCookieMs: number;
  /** Como as 8 h do cookie contam. Padrão: `deslizante`. */
  expiracaoCookie?: "deslizante" | "absoluta";
}

interface Sessao {
  id: string;
  login: string;
  /** Cookie vigente; `null` se foi invalidado. */
  cookie: string | null;
  cookieEmitidoEm: number;
  criadaEm: number;
  ativa: boolean;
}

export interface Credenciais {
  token: string;
  /** Vencimento do token no relógio do protocolo. */
  expiraEmMs: number;
  /** Validade do token a partir de agora, em ms (para montar `expira_em` na linha do tempo do `Date`). */
  ttlMs: number;
  cookie: string;
  cookieMaxAgeSegundos: number;
}

export type ErroSessao = "sessao_invalida" | "token_expirado" | "token_invalido";

export type ResultadoToken = { ok: true; login: string } | { ok: false; erro: ErroSessao };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

export class Sessoes {
  readonly #opcoes: OpcoesSessoes;
  readonly #agora: () => number;
  readonly #agoraSim: () => number;
  readonly #segredo = randomBytes(32);
  readonly #sessoes = new Map<string, Sessao>();
  /** Cookie vigente → id da sessão. Cookies antigos saem daqui, e por isso são recusados. */
  readonly #porCookie = new Map<string, string>();

  constructor(opcoes: OpcoesSessoes, agora: () => number, agoraSim: () => number = agora) {
    this.#opcoes = { ...opcoes };
    this.#agora = agora;
    this.#agoraSim = agoraSim;
  }

  get #absoluta(): boolean {
    return this.#opcoes.expiracaoCookie === "absoluta";
  }

  get ttlTokenMs(): number {
    return this.#opcoes.ttlTokenMs;
  }

  /** Muda a validade dos próximos tokens (os já emitidos mantêm a sua). */
  definirTtlToken(ms: number): void {
    this.#opcoes.ttlTokenMs = ms;
  }

  /** Quantas sessões estão ativas. */
  total(): number {
    return [...this.#sessoes.values()].filter((s) => s.ativa).length;
  }

  #assinar(dados: string): string {
    return createHmac("sha256", this.#segredo).update(dados).digest("base64url");
  }

  #emitir(s: Sessao): Credenciais {
    const agora = this.#agora();
    const ttlMs = this.#opcoes.ttlTokenMs;
    const expiraEmMs = agora + ttlMs;
    const agoraSim = this.#agoraSim();
    const cabecalho = b64({ alg: "HS256", typ: "JWT" });
    const corpo = b64({
      sub: s.login,
      sid: s.id,
      jti: randomBytes(8).toString("hex"),
      iat: Math.floor(agoraSim / 1000),
      exp: Math.floor((agoraSim + ttlMs) / 1000),
      pexp: expiraEmMs,
    });
    const token = `${cabecalho}.${corpo}.${this.#assinar(`${cabecalho}.${corpo}`)}`;
    if (s.cookie) this.#porCookie.delete(s.cookie);
    s.cookie = randomBytes(24).toString("base64url");
    s.cookieEmitidoEm = agora;
    this.#porCookie.set(s.cookie, s.id);
    const restanteMs = this.#absoluta ? Math.max(0, s.criadaEm + this.#opcoes.ttlCookieMs - agora) : this.#opcoes.ttlCookieMs;
    return { token, expiraEmMs, ttlMs, cookie: s.cookie, cookieMaxAgeSegundos: Math.round(restanteMs / 1000) };
  }

  /** Novo login: cria uma sessão própria. Não afeta as outras. */
  criar(login: string): Credenciais {
    const s: Sessao = {
      id: randomBytes(8).toString("hex"),
      login,
      cookie: null,
      cookieEmitidoEm: 0,
      criadaEm: this.#agora(),
      ativa: true,
    };
    this.#sessoes.set(s.id, s);
    return this.#emitir(s);
  }

  /** Sessão dona do cookie vigente, se ele ainda vale (sem trocar nada). */
  #sessaoDoCookie(cookie: string | undefined): Sessao | undefined {
    const id = cookie ? this.#porCookie.get(cookie) : undefined;
    const s = id ? this.#sessoes.get(id) : undefined;
    if (!s || !s.ativa || s.cookie !== cookie) return undefined;
    const inicio = this.#absoluta ? s.criadaEm : s.cookieEmitidoEm;
    if (this.#agora() - inicio >= this.#opcoes.ttlCookieMs) return undefined;
    return s;
  }

  /** O cookie ainda renovaria? Não troca o cookie. */
  cookieValido(cookie: string | undefined): boolean {
    return this.#sessaoDoCookie(cookie) !== undefined;
  }

  /** Renova com o cookie: devolve token e cookie novos; o cookie usado deixa de valer. */
  renovar(cookie: string | undefined): Credenciais | { erro: "sessao_invalida" } {
    const s = this.#sessaoDoCookie(cookie);
    if (!s) {
      // Cookie vencido: some do índice (não renova nunca mais).
      if (cookie) this.#porCookie.delete(cookie);
      return { erro: "sessao_invalida" };
    }
    return this.#emitir(s);
  }

  /** Encerra a sessão do cookie, se válido. */
  sair(cookie: string | undefined): void {
    const id = cookie ? this.#porCookie.get(cookie) : undefined;
    const s = id ? this.#sessoes.get(id) : undefined;
    if (!s) return;
    s.ativa = false;
    this.#porCookie.delete(cookie as string);
  }

  verificar(token: string | undefined): ResultadoToken {
    const partes = token?.split(".") ?? [];
    if (partes.length !== 3) return { ok: false, erro: "token_invalido" };
    const [cabecalho, corpo, assinatura] = partes as [string, string, string];
    const esperada = Buffer.from(this.#assinar(`${cabecalho}.${corpo}`));
    const recebida = Buffer.from(assinatura);
    if (esperada.length !== recebida.length || !timingSafeEqual(esperada, recebida)) {
      return { ok: false, erro: "token_invalido" };
    }
    let dados: { sid?: string; exp?: number; pexp?: number };
    try {
      dados = JSON.parse(Buffer.from(corpo, "base64url").toString("utf8"));
    } catch {
      return { ok: false, erro: "token_invalido" };
    }
    const venceEm = typeof dados.pexp === "number" ? dados.pexp : typeof dados.exp === "number" ? dados.exp * 1000 : undefined;
    if (venceEm === undefined || this.#agora() >= venceEm) {
      return { ok: false, erro: "token_expirado" };
    }
    const s = dados.sid ? this.#sessoes.get(dados.sid) : undefined;
    if (!s || !s.ativa) return { ok: false, erro: "sessao_invalida" };
    return { ok: true, login: s.login };
  }

  /**
   * Invalida todas as sessões: os cookies deixam de renovar e, a menos que `manterTokens`,
   * os tokens de acesso também deixam de valer.
   */
  invalidarTodas(opcoes: { manterTokens?: boolean } = {}): number {
    let n = 0;
    for (const s of this.#sessoes.values()) {
      if (!s.ativa) continue;
      n++;
      if (s.cookie) this.#porCookie.delete(s.cookie);
      s.cookie = null;
      if (!opcoes.manterTokens) s.ativa = false;
    }
    return n;
  }
}
