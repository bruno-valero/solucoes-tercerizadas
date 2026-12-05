/**
 * Ponto de entrada do coletor: `node apps/coletor/src/principal.ts`.
 * Variáveis: ver `config.ts`. Encerramento gracioso em SIGTERM/SIGINT: o laço termina a
 * requisição em andamento (para não perder um cookie recém-trocado), grava os contadores,
 * libera o lock e fecha o banco.
 */
import { aguardarBanco, criarConexao } from "@rotacerta/banco";
import { executarColetor } from "./coletor.ts";
import { lerConfig } from "./config.ts";
import { criarLog } from "./log.ts";
import { dormir } from "./tempo.ts";

const log = criarLog();
const config = lerConfig();
log.proteger(config.senha, true);

const controle = new AbortController();
let encerrando = false;
for (const sinal of ["SIGTERM", "SIGINT"] as const) {
  process.on(sinal, () => {
    if (encerrando) return;
    encerrando = true;
    log("coletor", `${sinal} recebido: encerrando com calma`);
    controle.abort();
    // Se algo travar, não segura o `docker stop` além do prazo dele (10 s).
    setTimeout(() => {
      log("coletor", "encerramento demorou demais: saindo");
      process.exit(0);
    }, 8_000).unref();
  });
}
// Último recurso: registra e segue. O laço já trata os erros esperados; isto só pega bugs.
process.on("unhandledRejection", (e) => log("coletor", `promessa rejeitada sem tratamento: ${(e as Error)?.stack ?? String(e)}`));

const sql = criarConexao();
await aguardarBanco(sql, { log: (m) => log("banco", m), tentativas: 60 });

while (!controle.signal.aborted) {
  try {
    await executarColetor({ sql, config, log, sinal: controle.signal });
  } catch (e) {
    // Banco fora no meio da partida, por exemplo. Tenta de novo; nunca sai sozinho.
    log("coletor", `falha na partida: ${(e as Error)?.message ?? String(e)}; nova tentativa em 5 s`);
    await dormir(5_000, controle.signal);
  }
}
await sql.end({ timeout: 5 });
log("coletor", "encerrado");
process.exit(0);
