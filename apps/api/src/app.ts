/**
 * Monta a API (Fastify) sobre uma conexão com o banco. Separado de `principal.ts` para os testes
 * criarem a aplicação com `app.inject`, sem abrir porta.
 *
 * A API só LÊ o nosso banco (o coletor é o único escritor). As únicas escritas são pedidos ao
 * coletor: atualizar uma entrega (`POST /api/entregas/:codigo/atualizar`, fila de detalhes com
 * prioridade máxima) e reconciliar agora (`POST /api/reconciliar`, só grava o instante do pedido). A tabela `sessao_portal` nunca é consultada aqui.
 */
import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import type { Conexao } from "@rotacerta/banco";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { contaComoAtividade, registrarAtividade } from "./atividade.ts";
import { ErroHttp } from "./erros.ts";
import { rotasEntregas } from "./rotas/entregas.ts";
import { rotasPainel } from "./rotas/painel.ts";
import { rotasReconciliacao } from "./rotas/reconciliacao.ts";
import { rotasSincronizacao } from "./rotas/sincronizacao.ts";

export interface OpcoesApp {
  /** Pasta do build da interface (`apps/web/dist`). Ausente = só a API. */
  pastaWeb?: string;
  logger?: boolean;
}

/** Códigos de erro de rede/conexão do postgres.js e do Node, e classes 08 (conexão), 53 (recursos) e 57 (desligamento) do Postgres. */
const CODIGOS_DE_CONEXAO = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "EPIPE",
  "CONNECT_TIMEOUT", "CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED", "CONNECTION_CONNECT_TIMEOUT",
]);
export function ehErroDeConexao(erro: unknown): boolean {
  const bruto = (erro as { code?: unknown } | null)?.code;
  const codigo = typeof bruto === "string" ? bruto : "";
  return CODIGOS_DE_CONEXAO.has(codigo) || /^(08|53|57)/.test(codigo);
}

export async function criarApp(sql: Conexao, opcoes: OpcoesApp = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opcoes.logger ?? false });

  app.setErrorHandler((erro: Error & { statusCode?: number }, _req, resposta: FastifyReply) => {
    if (erro instanceof ErroHttp) {
      return resposta.code(erro.status).send({ erro: erro.codigo, mensagem: erro.message });
    }
    if (ehErroDeConexao(erro)) {
      app.log.error({ erro }, "banco indisponível");
      return resposta.code(503).send({ erro: "banco_indisponivel", mensagem: "Banco de dados indisponível." });
    }
    const status = erro.statusCode && erro.statusCode >= 400 && erro.statusCode < 500 ? erro.statusCode : 500;
    if (status === 500) app.log.error({ erro }, "erro interno");
    return resposta.code(status).send({
      erro: status === 500 ? "erro_interno" : "requisicao_invalida",
      mensagem: status === 500 ? "Erro interno do servidor." : erro.message,
    });
  });

  // Sinal de atividade para o coletor (ver atividade.ts): sem await, a resposta não espera.
  app.addHook("onRequest", (req, _resposta, feito) => {
    if (contaComoAtividade(req.url)) registrarAtividade(sql, (mensagem, erro) => app.log.error({ erro }, mensagem));
    feito();
  });

  app.get("/api/saude", async (_req, resposta) => {
    try {
      await sql`select 1`;
      return { ok: true, banco: true };
    } catch (erro) {
      app.log.error({ erro }, "ping ao banco falhou");
      return resposta.code(503).send({ ok: false, banco: false });
    }
  });

  await app.register(rotasEntregas(sql));
  await app.register(rotasPainel(sql));
  await app.register(rotasReconciliacao(sql));
  await app.register(rotasSincronizacao(sql));

  if (opcoes.pastaWeb && existsSync(opcoes.pastaWeb)) {
    await app.register(fastifyStatic, { root: opcoes.pastaWeb });
    app.setNotFoundHandler((req, resposta) => {
      if (req.url.startsWith("/api/")) {
        return resposta.code(404).send({ erro: "nao_encontrado", mensagem: "Rota não encontrada." });
      }
      // Fallback da SPA.
      return resposta.sendFile("index.html");
    });
  } else {
    app.setNotFoundHandler((_req, resposta) =>
      resposta.code(404).send({ erro: "nao_encontrado", mensagem: "Rota não encontrada." }),
    );
    if (opcoes.pastaWeb) app.log.warn(`build da web ausente em ${opcoes.pastaWeb}; só a API será servida`);
  }

  return app;
}
