/** Limite de requisições das rotas /v2: cabeçalhos X-RateLimit-* e 429. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROTOCOLO_MANUAL, subir } from "../apoio/ajuda.ts";

describe("limite de requisições", async () => {
  const c = await subir({ ...PROTOCOLO_MANUAL, limiteRequisicoes: { max: 5, janelaMs: 2000 } });
  const { token } = await c.entrar();

  it("rotas /v2 enviam Limit, Remaining e Reset; remaining decresce", async () => {
    c.portal.controle.avancar(2000);
    for (const rota of ["/api/_/v2/entregas", "/api/_/v2/painel/resumo", "/api/_/v2/entregas/RCINEXISTENTE"]) {
      c.portal.controle.avancar(2000);
      const r = await c.get(rota, token);
      assert.equal(r.headers.get("x-ratelimit-limit"), "5", rota);
      assert.equal(r.headers.get("x-ratelimit-remaining"), "4", rota);
      assert.equal(r.headers.get("x-ratelimit-reset"), "2", rota);
    }
    c.portal.controle.avancar(2000);
    const restantes = [];
    for (let i = 0; i < 3; i++) restantes.push((await c.get("/api/_/v2/entregas?por_pagina=1", token)).headers.get("x-ratelimit-remaining"));
    assert.deepEqual(restantes, ["4", "3", "2"]);
  });

  it("estourar o limite dá 429 com a mensagem do portal e remaining 0", async () => {
    c.portal.controle.avancar(2000);
    for (let i = 0; i < 5; i++) assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 200);
    const r = await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal(r.status, 429);
    assert.match(r.corpo.mensagem, /^Muitas consultas em sequência/);
    assert.equal(r.headers.get("x-ratelimit-remaining"), "0");
    assert.equal(r.headers.get("x-ratelimit-limit"), "5");
  });

  it("a janela reinicia quando o tempo passa", async () => {
    c.portal.controle.avancar(2000);
    for (let i = 0; i < 5; i++) await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 429);
    c.portal.controle.avancar(1000);
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 429, "meia janela depois ainda bloqueia");
    c.portal.controle.avancar(1000);
    const r = await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("x-ratelimit-remaining"), "4");
  });

  it("/auth e /conta não enviam cabeçalhos de limite nem contam", async () => {
    c.portal.controle.avancar(2000);
    for (let i = 0; i < 8; i++) {
      const r = await c.get("/api/_/conta/estado", token);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("x-ratelimit-limit"), null);
    }
    const login = await c.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(login.headers.get("x-ratelimit-limit"), null);
    const renovar = await c.pedir("POST", "/api/_/auth/renovar", { cookie: login.cookie as string });
    assert.equal(renovar.headers.get("x-ratelimit-remaining"), null);
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).headers.get("x-ratelimit-remaining"), "4");
  });

  it("o limite e a janela são configuráveis, também em tempo de execução (20 -> 40, 2 s)", async () => {
    c.portal.controle.configurar({ limiteRequisicoes: { max: 40, janelaMs: 2000 } });
    const r = await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal(r.headers.get("x-ratelimit-limit"), "40");
    assert.equal(r.headers.get("x-ratelimit-remaining"), "39");
    c.portal.controle.configurar({ limiteRequisicoes: { max: 20, janelaMs: 5000 } });
    const r2 = await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal(r2.headers.get("x-ratelimit-limit"), "20");
    assert.equal(r2.headers.get("x-ratelimit-reset"), "5");
  });
});
