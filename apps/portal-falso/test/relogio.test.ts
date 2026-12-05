/** Relógio híbrido, cabeçalho Date vindo do relógio simulado e expiração absoluta do cookie. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROTOCOLO_MANUAL, subir } from "../apoio/ajuda.ts";

const HORA = 3_600_000;
const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const LOGIN = { login: "demo", senha: "demo123" };

describe("cabeçalho Date", async () => {
  // Muito longe do relógio do Node, para que o teste só passe se o Date vier do relógio simulado.
  const c = await subir({ totalGeradas: 200, relogio: { inicio: "2031-03-15T12:00:00Z" } });
  const { token } = await c.entrar();
  const date = (h: Headers) => Date.parse(h.get("date") as string);

  it("é o instante simulado, não o do Node, e nenhum dado está depois dele", async () => {
    const r = await c.get("/api/_/v2/entregas?ordenar=-atualizado_em&por_pagina=50", token);
    const simulado = Date.parse(c.portal.controle.estado().agoraSimulada);
    assert.equal(date(r.headers), simulado);
    assert.ok(Math.abs(date(r.headers) - Date.now()) > 365 * 24 * HORA, "o Date não pode ser o do Node");
    assert.match(r.headers.get("date") as string, /^\w{3}, \d{2} \w{3} 2031 \d{2}:\d{2}:\d{2} GMT$/);
    for (const i of r.corpo.itens) assert.ok(Date.parse(i.atualizado_em) <= date(r.headers), i.codigo_rastreio);
  });

  it("anda junto com os dados quando o relógio avança", async () => {
    const antes = date((await c.get("/api/_/conta/estado", token)).headers);
    c.portal.controle.avancar(3 * HORA);
    const r = await c.get("/api/_/v2/entregas?ordenar=-atualizado_em&por_pagina=50", token);
    assert.equal(date(r.headers) - antes, 3 * HORA);
    // Com o tempo andando, as entregas novas têm atualizado_em recente, e ainda assim nunca depois do Date.
    assert.ok(r.corpo.itens.length > 0);
    for (const i of r.corpo.itens) assert.ok(Date.parse(i.atualizado_em) <= date(r.headers));
    const topo = Date.parse(r.corpo.itens[0].atualizado_em);
    assert.ok(date(r.headers) - topo < HORA, "o item mais novo é recente em relação ao Date");
  });

  it("toda resposta traz o Date simulado: sucesso, 401, 404, 429, 503, controle e front-end", async () => {
    const esperado = Date.parse(c.portal.controle.estado().agoraSimulada);
    const respostas = [
      await c.get("/api/_/v2/painel/resumo", token),
      await c.pedir("GET", "/api/_/conta/estado"),
      await c.get("/api/_/v2/entregas/NAO-EXISTE", token),
      await c.pedir("GET", "/api/_/rota-que-nao-existe", { token }),
      await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN }),
      await c.pedir("GET", "/api/_/v2/entregas", { token, cliente: null }),
      await c.pedir("GET", "/api/qualquer", { cliente: null }),
      await c.pedir("GET", "/_controle/estado", { cliente: null }),
      await c.pedir("GET", "/", { cliente: null }),
    ];
    c.portal.controle.falhas.ativar("erro_429", { alvo: "lista", requisicoes: 1 });
    respostas.push(await c.get("/api/_/v2/entregas", token));
    c.portal.controle.falhas.ativar("manutencao_503", { requisicoes: 1 });
    respostas.push(await c.get("/api/_/v2/entregas", token));
    assert.deepEqual(respostas.map((r) => r.status).slice(-2), [429, 503]);
    for (const r of respostas) assert.equal(date(r.headers), esperado, `status ${r.status}`);
  });

  it("expira_em do token está na mesma linha do tempo do Date (o token dura 180 s a partir dele)", async () => {
    const r = await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN });
    assert.equal(Date.parse(r.corpo.expira_em) - date(r.headers), 180_000);
  });
});

describe("relógio híbrido (padrão): o protocolo anda em tempo real, os dados só por avancar", () => {
  it("esperar o X-RateLimit-Reset libera o limite, com os dados parados", async () => {
    const c = await subir({ totalGeradas: 50, limiteRequisicoes: { max: 3, janelaMs: 1000 } });
    const { token } = await c.entrar();
    const antes = c.portal.controle.estado().agoraSimulada;
    for (let i = 0; i < 3; i++) assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 200);
    const bloqueada = await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal(bloqueada.status, 429);
    const reset = Number(bloqueada.headers.get("x-ratelimit-reset"));
    assert.equal(reset, 1);
    await dormir(reset * 1000 + 100);
    const liberada = await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal(liberada.status, 200, "depois do Reset o cliente volta a ser atendido");
    assert.equal(liberada.headers.get("x-ratelimit-remaining"), "2");
    assert.equal(c.portal.controle.estado().agoraSimulada, antes, "os dados não andaram");
    assert.equal(c.portal.controle.estado().protocoloRelogio, "real");
  });

  it("avancar não vence o token nem a janela do limite (só os dados andam)", async () => {
    const c = await subir({ totalGeradas: 50, limiteRequisicoes: { max: 2, janelaMs: 2000 } });
    const { token } = await c.entrar();
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 200);
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 200);
    c.portal.controle.avancar(2 * HORA);
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 429, "a janela é do tempo real");
    assert.equal((await c.get("/api/_/conta/estado", token)).status, 200, "o token (3 min) segue valendo");
  });

  it("o token vence em tempo real", async () => {
    const c = await subir({ totalGeradas: 20, tokenTtlMs: 300 });
    const { token, cookie } = await c.entrar();
    assert.equal((await c.get("/api/_/conta/estado", token)).status, 200);
    await dormir(400);
    assert.equal((await c.get("/api/_/conta/estado", token)).corpo.erro, "token_expirado");
    const renovado = await c.pedir("POST", "/api/_/auth/renovar", { cookie });
    assert.equal(renovado.status, 200);
  });

  it("o limite de login também anda em tempo real", async () => {
    const c = await subir({ totalGeradas: 20, limiteLogin: { max: 1, janelaMs: 300 } });
    assert.equal((await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN })).status, 200);
    assert.equal((await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN })).status, 429);
    await dormir(400);
    assert.equal((await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN })).status, 200);
  });
});

describe("protocolo manual (opcional): só avancar o move", () => {
  it("esperar não libera o limite; avancar libera", async () => {
    const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 20, limiteRequisicoes: { max: 2, janelaMs: 300 } });
    const { token } = await c.entrar();
    await c.get("/api/_/v2/entregas?por_pagina=1", token);
    await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 429);
    await dormir(400);
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 429, "esperar não adianta");
    c.portal.controle.avancar(300);
    assert.equal((await c.get("/api/_/v2/entregas?por_pagina=1", token)).status, 200);
    assert.equal(c.portal.controle.estado().protocoloRelogio, "manual");
  });
});

describe("expiração do cookie de renovação", () => {
  const maxAge = (setCookie: string | undefined) => Number(/Max-Age=(\d+)/.exec(setCookie ?? "")?.[1]);
  const renovar = (c: Awaited<ReturnType<typeof subir>>, cookie: string) => c.pedir("POST", "/api/_/auth/renovar", { cookie });

  it("deslizante (padrão): as 8 h contam da última renovação; renovar sempre mantém a sessão", async () => {
    const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 20 });
    let { cookie } = await c.entrar();
    for (let i = 0; i < 3; i++) {
      c.portal.controle.avancar(5 * HORA);
      const r = await renovar(c, cookie);
      assert.equal(r.status, 200, `renovação ${i + 1}, ${5 * (i + 1)} h depois do login`);
      assert.equal(maxAge(r.headers.getSetCookie()[0]), 28_800);
      cookie = r.cookie as string;
    }
    c.portal.controle.avancar(8 * HORA + 1000);
    assert.equal((await renovar(c, cookie)).status, 401, "8 h sem renovar vence");
  });

  it("absoluta: as 8 h contam do login; renovar não estende, e o Max-Age é o que resta", async () => {
    const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 20, expiracaoCookie: "absoluta" });
    const login = await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN });
    assert.equal(maxAge(login.headers.getSetCookie()[0]), 28_800);
    c.portal.controle.avancar(5 * HORA);
    const r1 = await renovar(c, login.cookie as string);
    assert.equal(r1.status, 200);
    assert.equal(maxAge(r1.headers.getSetCookie()[0]), 3 * 3600, "restam 3 h, não 8");
    c.portal.controle.avancar(2 * HORA);
    const r2 = await renovar(c, r1.cookie as string);
    assert.equal(r2.status, 200, "7 h depois do login ainda vale");
    assert.equal(maxAge(r2.headers.getSetCookie()[0]), 3600);
    c.portal.controle.avancar(HORA + 1000);
    const r3 = await renovar(c, r2.cookie as string);
    assert.equal(r3.status, 401, "8 h depois do login a sessão acabou, mesmo com renovações recentes");
    assert.equal(r3.corpo.erro, "sessao_invalida");
  });

  it("absoluta: um segundo login começa a própria contagem", async () => {
    const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 20, expiracaoCookie: "absoluta" });
    const a = await c.entrar();
    c.portal.controle.avancar(7 * HORA);
    const b = await c.entrar();
    c.portal.controle.avancar(2 * HORA);
    assert.equal((await renovar(c, a.cookie)).status, 401);
    assert.equal((await renovar(c, b.cookie)).status, 200);
  });
});
