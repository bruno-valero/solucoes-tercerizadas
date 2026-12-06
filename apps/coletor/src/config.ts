/**
 * Configuração do coletor, lida das variáveis de ambiente (nunca do código).
 *   PORTAL_URL        base do portal, sem `/api/_` (ex.: https://rotacerta...; o falso: http://127.0.0.1:4010)
 *   RC_LOGIN, RC_SENHA credenciais do portal
 *   DATABASE_URL      Postgres
 *   TIMEOUT_MS        prazo de cada requisição (padrão 15000)
 *   TIMEOUT_AUTH_MS   prazo do login e da renovação (padrão 30000)
 *   LOGINS_POR_HORA   orçamento de logins (padrão 5)
 *   MODO_COLETOR      demo (incremental ~10 s com a interface aberta, ~30 s sem ela) ou repouso
 *                     (o dobro); padrão demo
 *   INCREMENTAL_*_S, INTERFACE_ATIVA_JANELA_S, MUDANCA_RECENTE_JANELA_S  ritmo do incremental (politica-incremental.ts)
 *   PORTAL_PREFIXO_DADOS  prefixo das rotas de dados (padrão /v2)
 *   PORTAL_CLIENTE    valor do X-RC-Client (padrão portal-web/3.4.1)
 *   MARGEM_INCREMENTAL_S  sobreposição do incremental (padrão 300; calibrada na etapa 8)
 *   RECONCILIACAO_INTERVALO_S  intervalo entre varreduras de reconciliação, contado do fim da anterior
 *                     (padrão 900 = 15 min; MODO_COLETOR=repouso dobra)
 */

import { CLIENTE_PORTAL } from "@rotacerta/contratos";
import { ritmoDoAmbiente, type ConfigRitmo } from "./politica-incremental.ts";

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
  /** Ritmo adaptativo do incremental. */
  ritmoIncremental: ConfigRitmo;
  /** Prefixo das rotas de dados, ex.: `/v2` (se o portal mudar de versão, ajusta-se no .env). */
  prefixoDados: string;
  /** Valor do cabeçalho `X-RC-Client`. */
  clientePortal: string;
  /** Intervalo entre varreduras de reconciliação (já dobrado no modo repouso). */
  reconciliacaoIntervaloMs: number;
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

/** `v3`, `/v3/` → `/v3`. Vazio → `/v2`. */
export function normalizarPrefixo(valor: string | undefined): string {
  const v = (valor ?? "").trim().replace(/^\/+|\/+$/g, "");
  return v ? `/${v}` : "/v2";
}

function numero(valor: string | undefined, padrao: number): number {
  const n = Number(valor);
  return valor !== undefined && valor !== "" && Number.isFinite(n) && n > 0 ? n : padrao;
}

export function lerConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const login = normalizarCredencial(env.RC_LOGIN);
  const senha = normalizarCredencial(env.RC_SENHA);
  const modo = env.MODO_COLETOR === "repouso" ? "repouso" : "demo";
  return {
    portalUrl: normalizarUrl(env.PORTAL_URL),
    login,
    senha,
    credenciaisPreenchidas: login !== "" && senha !== "",
    timeoutMs: numero(env.TIMEOUT_MS, 15_000),
    timeoutAuthMs: numero(env.TIMEOUT_AUTH_MS, 30_000),
    loginsPorHora: numero(env.LOGINS_POR_HORA, 5),
    modo,
    margemIncrementalMs: numero(env.MARGEM_INCREMENTAL_S, 300) * 1000,
    ritmoIncremental: ritmoDoAmbiente(env),
    prefixoDados: normalizarPrefixo(env.PORTAL_PREFIXO_DADOS),
    clientePortal: env.PORTAL_CLIENTE?.trim() || CLIENTE_PORTAL,
    reconciliacaoIntervaloMs: numero(env.RECONCILIACAO_INTERVALO_S, 900) * 1000 * (modo === "repouso" ? 2 : 1),
  };
}
