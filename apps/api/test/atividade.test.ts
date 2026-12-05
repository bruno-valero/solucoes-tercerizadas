/** Regras do sinal de atividade que não precisam de banco. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contaComoAtividade, registrarAtividade } from "../src/atividade.ts";

describe("contaComoAtividade", () => {
  it("conta as rotas de leitura da interface, com ou sem query string", () => {
    for (const u of ["/api/entregas", "/api/entregas?pagina=2", "/api/entregas/RC123", "/api/entregas/RC123/atualizar", "/api/status", "/api/status?incluir_ausentes=true", "/api/painel", "/api/sincronizacao"]) {
      assert.equal(contaComoAtividade(u), true, u);
    }
  });
  it("não conta /api/saude, a interface estática nem rotas parecidas", () => {
    for (const u of ["/api/saude", "/", "/index.html", "/api/entregasx", "/api/statuses", "/api/outra"]) {
      assert.equal(contaComoAtividade(u), false, u);
    }
  });
});

describe("registrarAtividade", () => {
  it("se o banco falha, só registra no log: nunca lança nem rejeita", async () => {
    const logs: string[] = [];
    const falho = (() => Promise.reject(new Error("banco fora"))) as never;
    registrarAtividade(falho, (mensagem) => logs.push(mensagem));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /atividade/);
  });
  it("se o cliente lança de forma síncrona, também só registra", async () => {
    const logs: string[] = [];
    const quebrado = (() => {
      throw new Error("x");
    }) as never;
    registrarAtividade(quebrado, (mensagem) => logs.push(mensagem));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(logs.length, 1);
  });
});
