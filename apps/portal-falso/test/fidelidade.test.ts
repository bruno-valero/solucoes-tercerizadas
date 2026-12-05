/**
 * Opções de fidelidade e de estado da conta: Retry-After, atualizado_desde estrito, mensagem de
 * sessao_invalida, painel com as 8 chaves, `encerrado`/`liberado` sobre /v2 e /auth/renovar, e a
 * robustez da borda HTTP.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { STATUS_CONHECIDOS } from "@rotacerta/contratos";
import { PROTOCOLO_MANUAL, subir } from "../apoio/ajuda.ts";

const AMOSTRAS = join(import.meta.dirname, "../../../amostras-api");
const LOGIN = { login: "demo", senha: "demo123" };
const LISTA = "/api/_/v2/entregas";

describe("Retry-After no 429", () => {
  const estourar = async (c: Awaited<ReturnType<typeof subir>>, token: string) => {
    for (let i = 0; i < 2; i++) await c.get(`${LISTA}?por_pagina=1`, token);
    return c.get(`${LISTA}?por_pagina=1`, token);
  };

  it("ausente por padrão (hipótese: o real nunca deu 429; vale para o limite de /v2, o de login e o 429 forçado)", async () => {
    const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 20, limiteRequisicoes: { max: 2, janelaMs: 2000 }, limiteLogin: { max: 1, janelaMs: 60_000 } });
    const { token } = await c.entrar();
    const r = await estourar(c, token);
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), null);
    assert.equal((await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN })).status, 429);
    assert.equal((await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN })).headers.get("retry-after"), null);
    c.portal.controle.falhas.ativar("erro_429");
    assert.equal((await c.get(`${LISTA}?por_pagina=1`, token)).headers.get("retry-after"), null);
  });

  it("com retryAfter, traz os segundos até a janela reiniciar (o mesmo do X-RateLimit-Reset)", async () => {
    const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 20, retryAfter: true, limiteRequisicoes: { max: 2, janelaMs: 2000 }, limiteLogin: { max: 1, janelaMs: 60_000 } });
    const { token } = await c.entrar();
    const r = await estourar(c, token);
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), "2");
    assert.equal(r.headers.get("retry-after"), r.headers.get("x-ratelimit-reset"));
    const login = await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN });
    assert.equal(login.status, 429);
    assert.equal(login.headers.get("retry-after"), "60");
    c.portal.controle.falhas.ativar("erro_429");
    assert.ok(Number((await c.get(`${LISTA}?por_pagina=1`, token)).headers.get("retry-after")) >= 1);
  });

  it("pode ser ligada e desligada em tempo de execução", async () => {
    const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 20, limiteRequisicoes: { max: 1, janelaMs: 2000 } });
    const { token } = await c.entrar();
    await c.get(`${LISTA}?por_pagina=1`, token);
    assert.equal((await c.get(`${LISTA}?por_pagina=1`, token)).headers.get("retry-after"), null);
    c.portal.controle.configurar({ retryAfter: true });
    assert.equal(c.portal.controle.estado().retryAfter, true);
    assert.equal((await c.get(`${LISTA}?por_pagina=1`, token)).headers.get("retry-after"), "2");
  });
});

describe("atualizado_desde estrito", async () => {
  const estrito = await subir({ totalGeradas: 100, atualizadoDesdeEstrito: true });
  const frouxo = await subir({ totalGeradas: 100 });
  const base = estrito.portal.controle.estado().agoraSimulada; // 2026-12-04T22:00:00-03:00
  const utc = new Date(Date.parse(base)).toISOString().replace(".000Z", "Z");
  const validos: [string, string][] = [
    ["ISO com fuso", base],
    ["sem fuso", base.slice(0, 19)],
    ["UTC com Z", utc],
    ["só minutos", base.slice(0, 16)],
  ];
  const invalidos: [string, string][] = [
    ["só a data", base.slice(0, 10)],
    ["com milissegundos", utc.replace("Z", ".000Z")],
    ["z minúsculo", utc.toLowerCase()],
    ["fuso sem dois-pontos", base.replace("-03:00", "-0300")],
    ["fuso só com horas", base.replace("-03:00", "-03")],
    ["+ virado em espaço", `${base.slice(0, 19)} 03:00`],
    ["só hora, sem segundos nem fuso mas com espaço", base.slice(0, 16).replace("T", " ")],
    ["texto", "ontem"],
    ["data impossível", "2026-02-31T10:00"],
  ];

  it("aceita os 4 formatos validados no real", async () => {
    const { token } = await estrito.entrar();
    for (const [nome, valor] of validos) {
      const r = await estrito.get(`${LISTA}?atualizado_desde=${encodeURIComponent(valor)}&por_pagina=1`, token);
      assert.equal(r.status, 200, nome);
    }
  });

  it("recusa o resto com 400 parametro_invalido", async () => {
    const { token } = await estrito.entrar();
    for (const [nome, valor] of invalidos) {
      const r = await estrito.get(`${LISTA}?atualizado_desde=${encodeURIComponent(valor)}&por_pagina=1`, token);
      assert.equal(r.status, 400, nome);
      assert.equal(r.corpo.erro, "parametro_invalido", nome);
      assert.equal(typeof r.corpo.mensagem, "string");
    }
  });

  it("sem o modo estrito (padrão), aceita também data simples, milissegundos e afins", async () => {
    const { token } = await frouxo.entrar();
    for (const valor of [base.slice(0, 10), utc.replace("Z", ".000Z"), base.replace("-03:00", "-0300")]) {
      assert.equal((await frouxo.get(`${LISTA}?atualizado_desde=${encodeURIComponent(valor)}&por_pagina=1`, token)).status, 200, valor);
    }
  });
});

describe("mensagem de sessao_invalida", () => {
  it("é igual à do portal real", async () => {
    const c = await subir({ totalGeradas: 20 });
    const real = JSON.parse(readFileSync(join(AMOSTRAS, "validacao/sonda-1-renovar-cookie-antigo.json"), "utf8")).corpo;
    assert.deepEqual(real, { erro: "sessao_invalida", mensagem: "Sessão inválida. Faça login novamente." });
    const { cookie } = await c.entrar();
    await c.pedir("POST", "/api/_/auth/renovar", { cookie });
    const reuso = await c.pedir("POST", "/api/_/auth/renovar", { cookie });
    assert.equal(reuso.status, 401);
    assert.deepEqual(reuso.corpo, real);
    // O mesmo erro numa rota autenticada, depois de a sessão ser invalidada.
    const s = await c.entrar();
    c.portal.controle.sessoes.invalidarTodas();
    assert.deepEqual((await c.get("/api/_/conta/estado", s.token)).corpo, real);
  });
});

describe("painel: por_status com as 8 chaves", () => {
  it("as que valem zero também aparecem, como na amostra real", async () => {
    const c = await subir({ totalGeradas: 3, diretorioAmostras: null, entregasPorHora: 0 });
    const { token } = await c.entrar();
    const r = await c.get("/api/_/v2/painel/resumo", token);
    const real = JSON.parse(readFileSync(join(AMOSTRAS, "painel_resumo.json"), "utf8")).corpo;
    assert.deepEqual(Object.keys(r.corpo.por_status), Object.keys(real.por_status), "mesmas chaves, na mesma ordem");
    assert.deepEqual([...Object.keys(r.corpo.por_status)].sort(), [...STATUS_CONHECIDOS].sort());
    const valores = Object.values(r.corpo.por_status) as number[];
    assert.equal(valores.reduce((a, b) => a + b, 0), 3);
    assert.ok(valores.filter((v) => v === 0).length >= 4, "com 3 entregas, ao menos 5 status valem zero");
  });

  it("status fora do conhecido aparece além das 8 chaves", async () => {
    const c = await subir({ totalGeradas: 20, diretorioAmostras: null });
    c.portal.controle.dados.statusNovo();
    const { token } = await c.entrar();
    const por = (await c.get("/api/_/v2/painel/resumo", token)).corpo.por_status;
    assert.equal(Object.keys(por).length, 9);
    assert.equal(por.aguardando_retirada, 1);
  });
});

describe("estado da conta sobre /v2 e /auth/renovar", () => {
  const preparar = async (opcoes: object = {}) => {
    const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 60, ...opcoes });
    const sessao = await c.entrar(); // o login só funciona com a conta ativa
    return { c, ...sessao, ctl: c.portal.controle };
  };

  it("padrão (normal): encerrado e não liberado não mudam /v2 (o que se viu no real)", async () => {
    const { c, token, ctl } = await preparar();
    ctl.conta.definir({ encerrado: true, liberado: false });
    const r = await c.get(`${LISTA}?por_pagina=5`, token);
    assert.equal(r.status, 200);
    assert.ok(r.corpo.total > 50);
    assert.equal((await c.get("/api/_/v2/painel/resumo", token)).status, 200);
  });

  for (const [rotulo, mudanca] of [["encerrado=true", { encerrado: true }], ["liberado=false", { liberado: false }]] as const) {
    it(`modo vazio com ${rotulo}: lista vazia, painel zerado e detalhe 404; desligado, volta`, async () => {
      const { c, token, ctl } = await preparar({ efeitoConta: { v2: "vazio" } });
      const codigo = (ctl.entregas() as any[])[0].codigo_rastreio;
      assert.equal((await c.get(`${LISTA}?por_pagina=5`, token)).corpo.total > 0, true, "conta normal: lista cheia");
      ctl.conta.definir(mudanca);
      const lista = await c.get(`${LISTA}?por_pagina=5`, token);
      assert.equal(lista.status, 200);
      assert.deepEqual(lista.corpo, { itens: [], pagina: 1, por_pagina: 5, total: 0, total_paginas: 0 });
      const painel = (await c.get("/api/_/v2/painel/resumo", token)).corpo;
      assert.equal(Object.values(painel.por_status).reduce((a: number, b) => a + (b as number), 0), 0);
      assert.equal(Object.keys(painel.por_status).length, 8);
      assert.equal(painel.entregues_hoje, 0);
      assert.equal(painel.por_dia.length, 14);
      assert.ok(painel.por_dia.every((d: any) => d.criadas === 0 && d.entregues === 0));
      assert.equal((await c.get(`${LISTA}/${codigo}`, token)).status, 404);
      assert.equal((await c.get(`${LISTA}?ordenar=peso_kg`, token)).status, 400, "parâmetros ainda são validados");
      assert.equal((await c.get("/api/_/conta/estado", token)).status, 200, "/conta não é afetada");
      ctl.conta.definir({ encerrado: false, liberado: true });
      assert.ok((await c.get(`${LISTA}?por_pagina=5`, token)).corpo.total > 0);
    });
  }

  it("modo 403 com encerrado=true: acesso_expirado", async () => {
    const { c, token, ctl } = await preparar({ efeitoConta: { v2: "403" } });
    ctl.conta.definir({ encerrado: true });
    for (const rota of [`${LISTA}?por_pagina=5`, `${LISTA}/QUALQUER`, "/api/_/v2/painel/resumo"]) {
      const r = await c.get(rota, token);
      assert.equal(r.status, 403, rota);
      assert.equal(r.corpo.erro, "acesso_expirado");
      assert.equal(typeof r.corpo.mensagem, "string");
      assert.deepEqual(Object.keys(r.corpo), ["erro", "mensagem"]);
      assert.notEqual(r.headers.get("x-ratelimit-limit"), null, "o 403 sai depois do limitador, como o resto de /v2");
    }
    assert.equal((await c.get("/api/_/conta/estado", token)).status, 200);
  });

  it("modo 403 com liberado=false: ambiente_em_preparacao; encerrado vence quando os dois valem", async () => {
    const { c, token, ctl } = await preparar({ efeitoConta: { v2: "403" } });
    ctl.conta.definir({ liberado: false });
    assert.equal((await c.get(`${LISTA}?por_pagina=5`, token)).corpo.erro, "ambiente_em_preparacao");
    ctl.conta.definir({ encerrado: true });
    assert.equal((await c.get(`${LISTA}?por_pagina=5`, token)).corpo.erro, "acesso_expirado");
    ctl.conta.definir({ encerrado: false, liberado: true });
    assert.equal((await c.get(`${LISTA}?por_pagina=5`, token)).status, 200);
  });

  it("o 401 de token inválido vem antes do 403 da conta", async () => {
    const { c, ctl } = await preparar({ efeitoConta: { v2: "403" } });
    ctl.conta.definir({ encerrado: true });
    assert.equal((await c.get(`${LISTA}?por_pagina=5`, "token.invalido.x")).status, 401);
  });

  it("/auth/renovar só é barrado com efeitoConta.renovar, mantendo o cookie intacto", async () => {
    const { c, cookie, ctl } = await preparar();
    ctl.conta.definir({ encerrado: true });
    const livre = await c.pedir("POST", "/api/_/auth/renovar", { cookie });
    assert.equal(livre.status, 200, "por padrão a renovação não olha a conta");
    ctl.configurar({ efeitoConta: { renovar: true } });
    const barrada = await c.pedir("POST", "/api/_/auth/renovar", { cookie: livre.cookie as string });
    assert.equal(barrada.status, 403);
    assert.equal(barrada.corpo.erro, "acesso_expirado");
    assert.equal(barrada.cookie, undefined, "não troca o cookie");
    ctl.conta.definir({ encerrado: false, liberado: false });
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie: livre.cookie as string })).corpo.erro, "ambiente_em_preparacao");
    ctl.conta.definir({ liberado: true });
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie: livre.cookie as string })).status, 200, "o cookie continuava valendo");
    ctl.conta.definir({ encerrado: true });
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie: "inventado" })).corpo.erro, "sessao_invalida", "cookie inválido continua 401");
  });

  it("as opções vêm de criarPortalFalso e o controle as reconfigura (e recusa modo inválido)", async () => {
    const { c, token, ctl } = await preparar({ efeitoConta: { v2: "403", renovar: true } });
    assert.deepEqual(ctl.estado().efeitoConta, { v2: "403", renovar: true });
    ctl.configurar({ efeitoConta: { v2: "normal" } });
    ctl.conta.definir({ encerrado: true });
    assert.equal((await c.get(`${LISTA}?por_pagina=5`, token)).status, 200);
    assert.throws(() => ctl.configurar({ efeitoConta: { v2: "outro" as any } }), /inválido/);
    const http = await c.pedir("POST", "/_controle/configuracao", { cliente: null, corpo: { efeitoConta: { v2: "vazio" } } });
    assert.equal(http.status, 200);
    assert.equal(ctl.estado().efeitoConta.v2, "vazio");
  });
});

describe("robustez da borda HTTP", async () => {
  const c = await subir({ totalGeradas: 20 });
  const { token } = await c.entrar();

  it("% malformado no código ou no caminho não vira 500", async () => {
    for (const caminho of ["/api/_/v2/entregas/%", "/api/_/v2/entregas/%E0%A4%A", "/api/_/v2/entregas/RC%ZZ", "/api/_/envio/%", "/api/_/%"]) {
      const r = await c.get(caminho, token);
      assert.ok(r.status === 400 || r.status === 404, `${caminho} -> ${r.status}`);
    }
    for (const caminho of ["/%", "/%E0%A4%A", "/assets/%", "/_controle/%"]) {
      const r = await c.pedir("GET", caminho, { cliente: null });
      assert.ok(r.status === 400 || r.status === 404 || r.status === 200, `${caminho} -> ${r.status}`);
      assert.notEqual(r.status, 500);
    }
    assert.equal((await c.get("/api/_/v2/entregas?busca=%E0%A4%A&uf_destino=%", token)).status, 200, "% na consulta é tolerado");
  });

  it("código com caractere codificado válido ainda é decodificado", async () => {
    const r = await c.get("/api/_/v2/entregas/RC%20X", token);
    assert.equal(r.status, 404);
    assert.equal(r.corpo.erro, "nao_encontrado");
  });
});

describe("log não vaza o link de envio", () => {
  it("/envio/<link> aparece como /envio/<REDIGIDO>, no sucesso e no 404", async () => {
    const linhas: string[] = [];
    const c = await subir({ totalGeradas: 10, log: (l) => linhas.push(l) });
    const { token } = await c.entrar();
    const link = ((await c.get("/api/_/conta/estado", token)).corpo as { envio_link: string }).envio_link;
    assert.equal((await c.pedir("GET", `/api/_/envio/${link}`)).status, 200);
    assert.equal((await c.pedir("POST", `/api/_/envio/${link}?x=1`, { corpo: {} })).status, 200);
    assert.equal((await c.pedir("GET", "/api/_/envio/outro-link")).status, 404);
    await new Promise((r) => setTimeout(r, 50)); // o log sai no `close` da resposta
    const log = linhas.join("\n");
    assert.match(log, /GET \/api\/_\/envio\/<REDIGIDO> -> 200/);
    assert.match(log, /POST \/api\/_\/envio\/<REDIGIDO>\?x=1 -> 200/);
    assert.match(log, /GET \/api\/_\/envio\/<REDIGIDO> -> 404/);
    assert.ok(!log.includes(link), "o link de envio não pode estar no log");
    assert.ok(!log.includes("outro-link"));
  });
});
