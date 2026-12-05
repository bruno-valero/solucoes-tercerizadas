/**
 * Guardas de partida: nada toca o portal com credenciais vazias, com a base de outro portal ou
 * enquanto outro coletor segura o lock. A identidade é gravada no primeiro acesso bem-sucedido.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { credencialVazia, lerConfig, normalizarUrl } from "../src/config.ts";
import { CHAVE_LOCK_COLETOR } from "../src/guardas.ts";
import { configDe, criarAmbiente, esperarAte, esperarModo, modoAtual, PULAR, rodarColetor } from "./apoio.ts";

describe("configuração", () => {
  it("credencial vazia: '', espaços, aspas vazias", () => {
    for (const v of [undefined, "", "   ", "''", '""', " ' ' ", '"  "']) assert.equal(credencialVazia(v), true, JSON.stringify(v));
    for (const v of ["demo", " demo ", "'a'", "0"]) assert.equal(credencialVazia(v), false, v);
  });

  it("URL normalizada; inválida vira null", () => {
    assert.equal(normalizarUrl("https://Exemplo.com.br/"), "https://exemplo.com.br");
    assert.equal(normalizarUrl("http://127.0.0.1:4011"), "http://127.0.0.1:4011");
    assert.equal(normalizarUrl("ftp://x"), null);
    assert.equal(normalizarUrl("não é url"), null);
    assert.equal(lerConfig({ RC_LOGIN: "demo", RC_SENHA: "  " }).credenciaisPreenchidas, false);
  });
});

describe("guardas de partida", { skip: PULAR }, () => {
  for (const [nome, extra] of [
    ["senha só com espaços", { senha: "   ", credenciaisPreenchidas: false }],
    ["PORTAL_URL ausente", { portalUrl: null }],
  ] as const) {
    it(`${nome} → parado, sem nenhuma requisição, processo vivo`, async () => {
      const amb = await criarAmbiente();
      const c = rodarColetor(amb, { config: configDe(amb.portal, extra) });
      try {
        await esperarModo(amb, "parado");
        assert.match((await modoAtual(amb)).motivo_modo ?? "", /nenhuma requisição foi feita/);
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(amb.requisicoes(), 0);
      } finally {
        await c.parar();
        await amb.fechar();
      }
    });
  }

  it("base de outro portal → parado, sem nenhuma requisição", async () => {
    const amb = await criarAmbiente();
    await amb.banco.sql`update estado_coletor set portal_url = 'https://rotacerta.exemplo', portal_login = 'demo'`;
    const c = rodarColetor(amb);
    try {
      await esperarModo(amb, "parado");
      const { motivo_modo } = await modoAtual(amb);
      assert.match(motivo_modo ?? "", /outro portal ou conta .*URL gravada https:\/\/rotacerta\.exemplo/);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(amb.requisicoes(), 0);
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });

  it("base de outro login → parado, e o login não aparece na mensagem", async () => {
    const amb = await criarAmbiente();
    await amb.banco.sql`update estado_coletor set portal_login = 'fulano'`;
    const c = rodarColetor(amb);
    try {
      await esperarModo(amb, "parado");
      const { motivo_modo } = await modoAtual(amb);
      assert.match(motivo_modo ?? "", /login diferente do configurado/);
      assert.doesNotMatch(motivo_modo ?? "", /fulano/);
      assert.equal(amb.requisicoes(), 0);
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });

  it("primeira execução grava a identidade depois do primeiro acesso; a segunda confere e segue", async () => {
    const amb = await criarAmbiente();
    try {
      const c = rodarColetor(amb);
      await esperarModo(amb, "operando");
      await c.parar();
      const [l] = await amb.banco.sql<{ portal_url: string; portal_login: string }[]>`select portal_url, portal_login from estado_coletor`;
      assert.deepEqual({ ...l }, { portal_url: amb.portal.url, portal_login: "demo" });
      assert.ok(amb.log.linhas.some((x) => /identidade do portal gravada/.test(x)));

      const logins = amb.requisicoes("login");
      await amb.banco.sql`update estado_coletor set modo = 'iniciando'`;
      const d = rodarColetor(amb);
      await esperarModo(amb, "operando");
      await d.parar();
      assert.equal(amb.requisicoes("login"), logins, "reinício reaproveitou a sessão");
    } finally {
      await amb.fechar();
    }
  });

  it("senha recusada pelo portal → parado (sem insistir no login)", async () => {
    const amb = await criarAmbiente();
    const c = rodarColetor(amb, { config: configDe(amb.portal, { senha: "errada" }) });
    try {
      await esperarModo(amb, "parado");
      assert.match((await modoAtual(amb)).motivo_modo ?? "", /credenciais_invalidas/);
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(amb.requisicoes("login"), 1);
      const [l] = await amb.banco.sql<{ portal_url: string | null }[]>`select portal_url from estado_coletor`;
      assert.equal(l!.portal_url, null, "identidade não gravada sem um acesso bem-sucedido");
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });

  it("segundo coletor: espera o lock sem tocar no portal; assume quando o primeiro sai", async () => {
    const amb = await criarAmbiente();
    const outro = await amb.banco.sql.reserve();
    await outro`select pg_advisory_lock(${CHAVE_LOCK_COLETOR})`;
    const c = rodarColetor(amb);
    try {
      await esperarAte(() => amb.log.linhas.some((l) => /outro coletor já está ativo/.test(l)), 5_000, "aviso do lock");
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(amb.requisicoes(), 0, "nenhuma requisição enquanto outro coletor segura o lock");
      await outro`select pg_advisory_unlock(${CHAVE_LOCK_COLETOR})`;
      await esperarModo(amb, "operando");
      assert.ok(amb.log.linhas.some((l) => /lock obtido/.test(l)));
    } finally {
      outro.release();
      await c.parar();
      await amb.fechar();
    }
  });

  it("dois coletores ao mesmo tempo: só um fala com o portal", async () => {
    const amb = await criarAmbiente();
    const a = rodarColetor(amb);
    try {
      await esperarModo(amb, "operando");
      const b = rodarColetor(amb);
      await esperarAte(() => amb.log.linhas.filter((l) => /outro coletor já está ativo/.test(l)).length >= 1, 5_000, "segundo esperando");
      assert.equal(amb.requisicoes("login"), 1);
      await b.parar();
    } finally {
      await a.parar();
      await amb.fechar();
    }
  });
});
