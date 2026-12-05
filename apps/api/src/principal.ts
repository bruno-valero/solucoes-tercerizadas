import { fileURLToPath } from "node:url";
import { criarConexao } from "@rotacerta/banco";
import { criarApp } from "./app.ts";

const porta = Number(process.env.PORTA_API ?? 3000);
// No host (make dev) só escuta localmente; no Compose a imagem define HOST_API=0.0.0.0
// e a porta é publicada só em 127.0.0.1.
const host = process.env.HOST_API ?? "127.0.0.1";
const pastaWeb = fileURLToPath(new URL("../../web/dist/", import.meta.url));

const sql = criarConexao();
const app = await criarApp(sql, { pastaWeb, logger: true });

async function encerrar(sinal: string) {
  app.log.info(`${sinal} recebido, encerrando`);
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.on("SIGTERM", () => void encerrar("SIGTERM"));
process.on("SIGINT", () => void encerrar("SIGINT"));

await app.listen({ port: porta, host });
