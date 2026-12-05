import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { criarConexao } from "@rotacerta/banco";
import Fastify from "fastify";

const porta = Number(process.env.PORTA_API ?? 3000);
// No host (make dev) só escuta localmente; no Compose a imagem define HOST_API=0.0.0.0
// e a porta é publicada só em 127.0.0.1.
const host = process.env.HOST_API ?? "127.0.0.1";
const pastaWeb = fileURLToPath(new URL("../../web/dist/", import.meta.url));

const sql = criarConexao();
const app = Fastify({ logger: true });

app.get("/api/saude", async (_req, resposta) => {
  try {
    await sql`select 1`;
    return { ok: true, banco: true };
  } catch (erro) {
    app.log.error({ erro }, "ping ao banco falhou");
    return resposta.code(503).send({ ok: false, banco: false });
  }
});

// Interface estática (build de apps/web), quando existir.
if (existsSync(pastaWeb)) {
  await app.register(fastifyStatic, { root: pastaWeb });
  app.setNotFoundHandler((req, resposta) => {
    if (req.url.startsWith("/api/")) {
      return resposta.code(404).send({ erro: "não encontrado" });
    }
    // Fallback da SPA.
    return resposta.sendFile("index.html");
  });
} else {
  app.log.warn(`build da web ausente em ${pastaWeb}; só a API será servida`);
}

async function encerrar(sinal: string) {
  app.log.info(`${sinal} recebido, encerrando`);
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.on("SIGTERM", () => void encerrar("SIGTERM"));
process.on("SIGINT", () => void encerrar("SIGINT"));

await app.listen({ port: porta, host });
