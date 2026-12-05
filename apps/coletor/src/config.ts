/**
 * Configuração do coletor, lida das variáveis de ambiente (nunca do código).
 *   PORTAL_URL        base do portal, sem `/api/_` (ex.: https://rotacerta...; o falso: http://127.0.0.1:4010)
 *   RC_LOGIN, RC_SENHA credenciais do portal
 *   DATABASE_URL      Postgres
 *   TIMEOUT_MS        prazo de cada requisição (padrão 15000)
 *   LOGINS_POR_HORA   orçamento de logins (padrão 5)
 */

export interface Config {
  /** URL normalizada (sem barra final), ou `null` se ausente ou inválida. */
  portalUrl: string | null;
  login: string;
  senha: string;
  /** `false` se login ou senha estiverem vazios, só com espaços ou só com aspas. */
  credenciaisPreenchidas: boolean;
  timeoutMs: number;
  loginsPorHora: number;
}

/**
 * Vazio, só espaços ou só aspas (`""`, `''`) contam como "não preenchido", como no alvo
 * `make credenciais`: um login com credencial vazia gastaria o limite de login do portal.
 */
export function credencialVazia(valor: string | undefined): boolean {
  let v = (valor ?? "").trim();
  const aspas = v.match(/^(['"])(.*)\1$/s);
  if (aspas) v = (aspas[2] as string).trim();
  return v === "";
}

/** `https://Host/x/` → `https://host/x`. `null` se não for http(s). */
export function normalizarUrl(valor: string | undefined): string | null {
  if (!valor?.trim()) return null;
  try {
    const u = new URL(valor.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

function numero(valor: string | undefined, padrao: number): number {
  const n = Number(valor);
  return valor !== undefined && valor !== "" && Number.isFinite(n) && n > 0 ? n : padrao;
}

export function lerConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const login = (env.RC_LOGIN ?? "").trim();
  const senha = env.RC_SENHA ?? "";
  return {
    portalUrl: normalizarUrl(env.PORTAL_URL),
    login,
    senha,
    credenciaisPreenchidas: !credencialVazia(env.RC_LOGIN) && !credencialVazia(env.RC_SENHA),
    timeoutMs: numero(env.TIMEOUT_MS, 15_000),
    loginsPorHora: numero(env.LOGINS_POR_HORA, 5),
  };
}
