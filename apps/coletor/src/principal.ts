/**
 * Ponto de entrada do coletor: `node apps/coletor/src/principal.ts`.
 * Variáveis: ver `config.ts`. Encerramento gracioso em SIGTERM/SIGINT: o laço termina a
 * requisição em andamento (para não perder um cookie recém-trocado), grava os contadores,
 * libera o lock e fecha o banco.
 */
import { aguardarBanco, criarConexao } from "@rotacerta/banco";
import { executarColetor } from "./coletor.ts";
import { lerConfig } from "./config.ts";
import { OPCOES_CONEXAO_LOCK } from "./guardas.ts";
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
    // A requisição em andamento termina (até TIMEOUT_AUTH_MS, 30 s, numa renovação). Teto de
    // 35 s, abaixo do stop_grace_period do coletor no docker-compose.yml (40 s).
    setTimeout(() => {
      log("coletor", "encerramento demorou demais: saindo");
      process.exit(0);
    }, Math.max(config.timeoutMs, config.timeoutAuthMs) + 5_000).unref();
  });
}
// Último recurso: registra e segue. O laço já trata os erros esperados; isto só pega bugs.
process.on("unhandledRejection", (e) => log("coletor", `promessa rejeitada sem tratamento: ${(e as Error)?.stack ?? String(e)}`));
// Exceção fora de promessa: só a do driver numa conexão que o banco derrubou é tolerada (a conexão
// já foi dada como fechada e o laço reconecta). Qualquer outra é bug: registra e sai (o Compose reinicia).
process.on("uncaughtException", (e) => {
  if (e instanceof TypeError && /postgres\/src\/connection\.js/.test(e.stack ?? "")) {
    log("banco", `erro interno do driver numa conexão derrubada (ignorado): ${e.message}`);
    return;
  }
  log("coletor", `exceção não tratada: ${e.stack ?? String(e)}`);
  process.exit(1);
});

const sql = criarConexao();
let bancoPronto = false;

while (!controle.signal.aborted) {
  try {
    if (!bancoPronto) {
      await aguardarBanco(sql, { log: (m) => log("banco", m), tentativas: 60 });
      bancoPronto = true;
    }
    await executarColetor({
      sql,
      conexaoLock: () => criarConexao(undefined, OPCOES_CONEXAO_LOCK),
      config,
      log,
      sinal: controle.signal,
    });
  } catch (e) {
    // Banco fora na partida, por exemplo. Tenta de novo; nunca sai sozinho.
    log("coletor", `falha na partida: ${(e as Error)?.message ?? String(e)}; nova tentativa em 5 s`);
    await dormir(5_000, controle.signal);
  }
}
await sql.end({ timeout: 5 });
log("coletor", "encerrado");
process.exit(0);
