/**
 * Ponto de entrada do portal falso: `node apps/portal-falso/src/principal.ts`.
 *
 * Variáveis de ambiente (todas opcionais):
 *   PORTA (4010), HOST (0.0.0.0), SEMENTE (1), TOTAL_GERADAS (1800), ENTREGAS_POR_HORA (13),
 *   VELOCIDADE (1: acelera só o tempo dos dados, ex. 30 = 30x), RELOGIO (automatico | manual),
 *   PORTAL_LOGIN (demo), PORTAL_SENHA (demo123), TOKEN_TTL_S (180),
 *   LIMITE_REQ (40), JANELA_MS (2000), LIMITE_LOGIN (10), JANELA_LOGIN_S (300),
 *   AMOSTRAS_DIR, BUNDLE_DIR, SILENCIOSO (1 = sem log por requisição).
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
const opcoes: OpcoesPortalFalso = {
  porta: numero("PORTA") ?? 4010,
  host: env.HOST || "0.0.0.0",
  relogio: { modo: env.RELOGIO === "manual" ? "manual" : "automatico", velocidade: numero("VELOCIDADE") ?? 1 },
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
  ...(numero("LIMITE_LOGIN") !== undefined || numero("JANELA_LOGIN_S") !== undefined
    ? { limiteLogin: { max: numero("LIMITE_LOGIN") ?? 10, janelaMs: (numero("JANELA_LOGIN_S") ?? 300) * 1000 } }
    : {}),
};

const portal = await criarPortalFalso(opcoes);
const estado = portal.controle.estado();
console.log(
  `Portal falso em ${portal.url} (porta ${portal.porta}): ${estado.entregas} entregas, ` +
    `login ${credenciais.login} / ${credenciais.senha}, relógio ${estado.modoRelogio}.`,
);

for (const sinal of ["SIGINT", "SIGTERM"] as const) {
  process.once(sinal, () => {
    void portal.fechar().then(() => process.exit(0));
  });
}
