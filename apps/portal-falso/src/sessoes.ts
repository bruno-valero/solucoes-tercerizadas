/**
 * Sessões: o token de acesso (JWT HS256, curto) e o cookie de renovação `rc_rt` (8 h), com a regra
 * validada no portal real: cada renovação troca o cookie e invalida o anterior; um segundo login
 * não derruba a sessão anterior.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface OpcoesSessoes {
  /** Validade do token de acesso, em ms. Padrão: 3 minutos. */
  ttlTokenMs: number;
  /** Validade do cookie de renovação, em ms. Padrão: 8 horas. */
  ttlCookieMs: number;
}

interface Sessao {
  id: string;
  login: string;
  /** Cookie vigente; `null` se foi invalidado. */
  cookie: string | null;
  cookieEmitidoEm: number;
  ativa: boolean;
}

export interface Credenciais {
  token: string;
  expiraEmMs: number;
  cookie: string;
  cookieMaxAgeSegundos: number;
}

export type ErroSessao = "sessao_invalida" | "token_expirado" | "token_invalido";

export type ResultadoToken = { ok: true; login: string } | { ok: false; erro: ErroSessao };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

export class Sessoes {
  readonly #opcoes: OpcoesSessoes;
  readonly #agora: () => number;
  readonly #segredo = randomBytes(32);
  readonly #sessoes = new Map<string, Sessao>();
  /** Cookie vigente → id da sessão. Cookies antigos saem daqui, e por isso são recusados. */
  readonly #porCookie = new Map<string, string>();

  constructor(opcoes: OpcoesSessoes, agora: () => number) {
    this.#opcoes = { ...opcoes };
    this.#agora = agora;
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
    const expiraEmMs = agora + this.#opcoes.ttlTokenMs;
    const cabecalho = b64({ alg: "HS256", typ: "JWT" });
    const corpo = b64({
      sub: s.login,
      sid: s.id,
      jti: randomBytes(8).toString("hex"),
      iat: Math.floor(agora / 1000),
      exp: Math.floor(expiraEmMs / 1000),
    });
    const token = `${cabecalho}.${corpo}.${this.#assinar(`${cabecalho}.${corpo}`)}`;
    if (s.cookie) this.#porCookie.delete(s.cookie);
    s.cookie = randomBytes(24).toString("base64url");
    s.cookieEmitidoEm = agora;
    this.#porCookie.set(s.cookie, s.id);
    return { token, expiraEmMs, cookie: s.cookie, cookieMaxAgeSegundos: Math.round(this.#opcoes.ttlCookieMs / 1000) };
  }

  /** Novo login: cria uma sessão própria. Não afeta as outras. */
  criar(login: string): Credenciais {
    const s: Sessao = { id: randomBytes(8).toString("hex"), login, cookie: null, cookieEmitidoEm: 0, ativa: true };
    this.#sessoes.set(s.id, s);
    return this.#emitir(s);
  }

  /** Renova com o cookie: devolve token e cookie novos; o cookie usado deixa de valer. */
  renovar(cookie: string | undefined): Credenciais | { erro: "sessao_invalida" } {
    const id = cookie ? this.#porCookie.get(cookie) : undefined;
    const s = id ? this.#sessoes.get(id) : undefined;
    if (!s || !s.ativa || s.cookie !== cookie) return { erro: "sessao_invalida" };
    if (this.#agora() - s.cookieEmitidoEm >= this.#opcoes.ttlCookieMs) {
      this.#porCookie.delete(cookie as string);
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
    let dados: { sid?: string; exp?: number };
    try {
      dados = JSON.parse(Buffer.from(corpo, "base64url").toString("utf8"));
    } catch {
      return { ok: false, erro: "token_invalido" };
    }
    if (typeof dados.exp !== "number" || this.#agora() >= dados.exp * 1000) {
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
