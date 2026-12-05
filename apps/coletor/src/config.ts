/**
 * Configuração do coletor, lida das variáveis de ambiente (nunca do código).
 *   PORTAL_URL        base do portal, sem `/api/_` (ex.: https://rotacerta...; o falso: http://127.0.0.1:4010)
 *   RC_LOGIN, RC_SENHA credenciais do portal
 *   DATABASE_URL      Postgres
 *   TIMEOUT_MS        prazo de cada requisição (padrão 15000)
 *   TIMEOUT_AUTH_MS   prazo do login e da renovação (padrão 30000)
 *   LOGINS_POR_HORA   orçamento de logins (padrão 5)
 *   MODO_COLETOR      demo (incremental a cada 5–10 s) ou repouso (30–60 s); padrão demo
 *   INCREMENTAL_DEMO_S, INCREMENTAL_REPOUSO_S  faixas "mín-máx" em segundos (politica-incremental.ts)
 *   MARGEM_INCREMENTAL_S  sobreposição do incremental (padrão 300; calibrada na etapa 8)
 */

import { faixasDoAmbiente, type FaixasRitmo } from "./politica-incremental.ts";

export interface Config {
  /** URL normalizada (sem barra final), ou `null` se ausente ou inválida. */
  portalUrl: string | null;
  login: string;
  senha: string;
  /** `false` se login ou senha estiverem vazios ou só com espaços. */
  credenciaisPreenchidas: boolean;
  timeoutMs: number;
  /** Prazo das rotas `/auth/*` (login e renovação): maior, para não perder um cookie trocado. */
  timeoutAuthMs: number;
  loginsPorHora: number;
  modo: "demo" | "repouso";
  /** Sobreposição do incremental: lê desde `marca − margem`. */
  margemIncrementalMs: number;
  /** Faixas do intervalo do incremental por modo. */
  faixasIncremental: FaixasRitmo;
}

/**
 * A normalização das credenciais é só `trim`, a mesma para checar e para enviar (o Compose e o
 * `node --env-file` já tiram as aspas do `.env`). Vazio ou só espaços = "não preenchido": um login
 * com credencial vazia gastaria o limite de login do portal.
 */
export const normalizarCredencial = (valor: string | undefined): string => (valor ?? "").trim();
export const credencialVazia = (valor: string | undefined): boolean => normalizarCredencial(valor) === "";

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
  const login = normalizarCredencial(env.RC_LOGIN);
  const senha = normalizarCredencial(env.RC_SENHA);
  return {
    portalUrl: normalizarUrl(env.PORTAL_URL),
    login,
    senha,
    credenciaisPreenchidas: login !== "" && senha !== "",
    timeoutMs: numero(env.TIMEOUT_MS, 15_000),
    timeoutAuthMs: numero(env.TIMEOUT_AUTH_MS, 30_000),
    loginsPorHora: numero(env.LOGINS_POR_HORA, 5),
    modo: env.MODO_COLETOR === "repouso" ? "repouso" : "demo",
    margemIncrementalMs: numero(env.MARGEM_INCREMENTAL_S, 300) * 1000,
    faixasIncremental: faixasDoAmbiente(env),
  };
}
