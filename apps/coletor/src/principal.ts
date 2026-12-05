import { criarConexao } from "@rotacerta/banco";

const log = (mensagem: string) =>
  console.log(`[coletor] ${new Date().toISOString()} ${mensagem}`);

const sql = criarConexao();
await sql`select 1`;
log("coletor iniciado (vazio)");

// Mantém o processo vivo; a lógica real do coletor entra nas próximas etapas.
const vivo = setInterval(() => {}, 60_000);

let encerrando = false;
async function encerrar(sinal: string) {
  if (encerrando) return;
  encerrando = true;
  log(`${sinal} recebido, encerrando`);
  clearInterval(vivo);
  await sql.end({ timeout: 5 });
  log("encerrado");
  process.exit(0);
}
process.on("SIGTERM", () => void encerrar("SIGTERM"));
process.on("SIGINT", () => void encerrar("SIGINT"));
