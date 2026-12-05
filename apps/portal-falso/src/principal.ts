/**
 * Ponto de entrada do portal falso: `node apps/portal-falso/src/principal.ts`.
 *
 * Variáveis de ambiente (todas opcionais):
 *   PORTA (4010), HOST (127.0.0.1; no Docker o Compose define 0.0.0.0), SEMENTE (1),
 *   TOTAL_GERADAS (1800), ENTREGAS_POR_HORA (13),
 *   VELOCIDADE (1: acelera só o tempo dos dados, ex. 30 = 30x), RELOGIO (automatico | manual),
 *   RELOGIO_PROTOCOLO (real | manual; padrão real: janela do limite, token e cookie andam em tempo
 *   real mesmo com os dados parados; `manual` só anda com /_controle/avancar),
 *   PORTAL_LOGIN (demo), PORTAL_SENHA (demo123), TOKEN_TTL_S (180),
 *   LIMITE_REQ (40), JANELA_MS (2000), LIMITE_LOGIN (10), JANELA_LOGIN_S (300),
 *   JANELA_MIN_MS e JANELA_MAX_MS (ligam a janela variável do limite de /v2: sorteia entre os dois,
 *   ex. 2000 e 13000), JANELA_MUDA_S (a cada quantos segundos sorteia de novo; padrão 600),
 *   AMOSTRAS_DIR, BUNDLE_DIR, SILENCIOSO (1 = sem log por requisição).
 *
 * Fidelidade e mutações (padrões = o que se observou no portal real):
 *   EMPATES (nenhum | instavel), MUTACAO_ATUALIZADO_EM (i4 | agora), ATRASO_VISIBILIDADE_MS (30000),
 *   CONTA_V2 (normal | vazio | 403), CONTA_RENOVAR (1 = encerrado/não liberado barram /auth/renovar),
 *   RETRY_AFTER (1 = o 429 traz Retry-After), ATUALIZADO_DESDE_ESTRITO (1 = só os 4 formatos validados),
 *   COOKIE_EXPIRACAO (deslizante | absoluta).
 *
 * Front-end: http://localhost:4010 (login `demo` / `demo123`). Controle: `/_controle/...`
 * (veja `controle.ts`).
 */
import { criarPortalFalso } from "./servidor.ts";
import type { OpcoesPortalFalso } from "./opcoes.ts";

const env = process.env;

function numero(nome: string): number | undefined {
  const v = env[nome];
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`Variável ${nome} inválida: ${v}`);
  return n;
}

const credenciais = { login: env.PORTAL_LOGIN || "demo", senha: env.PORTAL_SENHA || "demo123" };
function opcao<T extends string>(nome: string, validos: readonly T[]): T | undefined {
  const v = env[nome];
  if (v === undefined || v === "") return undefined;
  if (!(validos as readonly string[]).includes(v)) throw new Error(`Variável ${nome} inválida: ${v} (use ${validos.join(" | ")})`);
  return v as T;
}

const ligado = (nome: string) => env[nome] === "1" || env[nome] === "true";

const empates = opcao("EMPATES", ["nenhum", "instavel"] as const);
const mutacaoAtualizadoEm = opcao("MUTACAO_ATUALIZADO_EM", ["i4", "agora"] as const);
const contaV2 = opcao("CONTA_V2", ["normal", "vazio", "403"] as const);
const expiracaoCookie = opcao("COOKIE_EXPIRACAO", ["deslizante", "absoluta"] as const);
const protocolo = opcao("RELOGIO_PROTOCOLO", ["real", "manual"] as const);

const opcoes: OpcoesPortalFalso = {
  porta: numero("PORTA") ?? 4010,
  // Fora do Docker, só a própria máquina alcança o portal; o Compose define HOST=0.0.0.0.
  host: env.HOST || "127.0.0.1",
  relogio: {
    modo: env.RELOGIO === "manual" ? "manual" : "automatico",
    velocidade: numero("VELOCIDADE") ?? 1,
    ...(protocolo ? { protocolo } : {}),
  },
  ...(empates ? { empates } : {}),
  ...(mutacaoAtualizadoEm ? { mutacaoAtualizadoEm } : {}),
  ...(numero("ATRASO_VISIBILIDADE_MS") !== undefined ? { atrasoVisibilidadeMs: numero("ATRASO_VISIBILIDADE_MS") as number } : {}),
  ...(contaV2 || env.CONTA_RENOVAR ? { efeitoConta: { ...(contaV2 ? { v2: contaV2 } : {}), renovar: ligado("CONTA_RENOVAR") } } : {}),
  ...(env.RETRY_AFTER ? { retryAfter: ligado("RETRY_AFTER") } : {}),
  ...(env.ATUALIZADO_DESDE_ESTRITO ? { atualizadoDesdeEstrito: ligado("ATUALIZADO_DESDE_ESTRITO") } : {}),
  ...(expiracaoCookie ? { expiracaoCookie } : {}),
  credenciais,
  ...(env.SILENCIOSO === "1" ? {} : { log: (linha: string) => console.log(`${new Date().toISOString()} ${linha}`) }),
  ...(numero("SEMENTE") !== undefined ? { semente: numero("SEMENTE") as number } : {}),
  ...(numero("TOTAL_GERADAS") !== undefined ? { totalGeradas: numero("TOTAL_GERADAS") as number } : {}),
  ...(numero("ENTREGAS_POR_HORA") !== undefined ? { entregasPorHora: numero("ENTREGAS_POR_HORA") as number } : {}),
  ...(env.AMOSTRAS_DIR ? { diretorioAmostras: env.AMOSTRAS_DIR } : {}),
  ...(env.BUNDLE_DIR ? { diretorioBundle: env.BUNDLE_DIR } : {}),
  ...(numero("TOKEN_TTL_S") !== undefined ? { tokenTtlMs: (numero("TOKEN_TTL_S") as number) * 1000 } : {}),
  ...(numero("LIMITE_REQ") !== undefined || numero("JANELA_MS") !== undefined
    ? { limiteRequisicoes: { max: numero("LIMITE_REQ") ?? 40, janelaMs: numero("JANELA_MS") ?? 2000 } }
    : {}),
  ...(numero("JANELA_MIN_MS") !== undefined || numero("JANELA_MAX_MS") !== undefined
    ? {
        janelaVariavel: {
          minMs: numero("JANELA_MIN_MS") ?? 2000,
          maxMs: numero("JANELA_MAX_MS") ?? 13_000,
          mudaACadaMs: (numero("JANELA_MUDA_S") ?? 600) * 1000,
        },
      }
    : {}),
  ...(numero("LIMITE_LOGIN") !== undefined || numero("JANELA_LOGIN_S") !== undefined
    ? { limiteLogin: { max: numero("LIMITE_LOGIN") ?? 10, janelaMs: (numero("JANELA_LOGIN_S") ?? 300) * 1000 } }
    : {}),
};

const portal = await criarPortalFalso(opcoes);
const estado = portal.controle.estado();
// A senha não vai para o log (ele pode acabar em arquivo ou em captura de tela).
console.log(
  `Portal falso em ${portal.url} (porta ${portal.porta}): ${estado.entregas} entregas, ` +
    `login ${credenciais.login}, relógio ${estado.modoRelogio} (protocolo ${estado.protocoloRelogio}).`,
);

for (const sinal of ["SIGINT", "SIGTERM"] as const) {
  process.once(sinal, () => {
    void portal.fechar().then(() => process.exit(0));
  });
}
