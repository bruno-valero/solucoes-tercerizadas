/**
 * O portal que evolui: rota inexistente com a assinatura do framework, 503 em JSON, 500 no detalhe,
 * falhas de mudança técnica (rota removida, outro cliente, envelope diferente, descontinuação) e a
 * janela do limite que varia ao longo do dia.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROTOCOLO_MANUAL, subir } from "../apoio/ajuda.ts";

const LISTA = "/api/_/v2/entregas?por_pagina=5";
const LOGIN = { login: "demo", senha: "demo123" };

describe("rota inexistente (observado: sonda de versões)", async () => {
  const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 30 });
  const { token } = await c.entrar();

  it("404 {detail: Not Found}, sem X-RateLimit-* e sem o envelope da aplicação", async () => {
    for (const caminho of ["/api/_/v1/entregas?por_pagina=1", "/api/_/v3/entregas?por_pagina=1", "/api/_/v2/outra/coisa", "/api/_/nada"]) {
      const r = await c.get(caminho, token);
      assert.equal(r.status, 404, caminho);
      assert.deepEqual(r.corpo, { detail: "Not Found" }, caminho);
      assert.equal(r.headers.get("x-ratelimit-limit"), null, caminho);
      assert.equal(r.headers.get("x-ratelimit-reset"), null, caminho);
    }
  });

  it("não gasta o limite de /v2", async () => {
    const a = await c.get("/api/_/v2/entregas?por_pagina=1", token);
    await c.get("/api/_/v1/entregas", token);
    await c.get("/api/_/v1/entregas", token);
    const b = await c.get("/api/_/v2/entregas?por_pagina=1", token);
    assert.equal(Number(a.headers.get("x-ratelimit-remaining")) - 1, Number(b.headers.get("x-ratelimit-remaining")));
  });

  it("o 404 do detalhe de um código inexistente continua sendo nao_encontrado com mensagem", async () => {
    const r = await c.get("/api/_/v2/entregas/RCINEXISTENTE", token);
    assert.equal(r.status, 404);
    assert.deepEqual(r.corpo, { erro: "nao_encontrado", mensagem: "Entrega não encontrada." });
    assert.notEqual(r.headers.get("x-ratelimit-limit"), null);
  });

  it("/api fora do prefixo do portal também dá o 404 do framework", async () => {
    const r = await c.pedir("GET", "/api/outra", { cliente: null });
    assert.deepEqual(r.corpo, { detail: "Not Found" });
  });
});

describe("500 erro_interno no detalhe (observado)", async () => {
  const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 30 });
  const { token } = await c.entrar();
  it("corpo {erro: erro_interno, mensagem} e cabeçalhos de limite", async () => {
    const codigo = (c.portal.controle.entregas() as any[])[0].codigo_rastreio;
    c.portal.controle.falhas.ativar("erro_500", { alvo: "detalhe", probabilidade: 1 });
    const r = await c.get(`/api/_/v2/entregas/${codigo}`, token);
    assert.equal(r.status, 500);
    assert.deepEqual(r.corpo, { erro: "erro_interno", mensagem: "Erro interno do servidor." });
    assert.notEqual(r.headers.get("x-ratelimit-limit"), null);
  });
});

describe("servico_indisponivel_503", async () => {
  const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 30 });
  const ctl = c.portal.controle;
  const { token } = await c.entrar();
  const codigo = (ctl.entregas() as any[])[0].codigo_rastreio;

  it("503 JSON servico_indisponivel na lista e no detalhe, com Content-Type JSON (não o HTML da manutenção)", async () => {
    ctl.falhas.ativar("servico_indisponivel_503", { alvo: ["lista", "detalhe"] });
    for (const caminho of [LISTA, `/api/_/v2/entregas/${codigo}`]) {
      const r = await c.get(caminho, token);
      assert.equal(r.status, 503, caminho);
      assert.match(r.headers.get("content-type") ?? "", /^application\/json/);
      assert.equal(r.corpo.erro, "servico_indisponivel");
      assert.equal(typeof r.corpo.mensagem, "string");
      assert.notEqual(r.headers.get("x-ratelimit-limit"), null);
    }
    assert.equal((await c.get("/api/_/v2/painel/resumo", token)).status, 200, "só o alvo");
    ctl.falhas.desligar("servico_indisponivel_503");
    assert.equal((await c.get(LISTA, token)).status, 200);
  });

  it("probabilidade imita o padrão intermitente e a retentativa cura", async () => {
    ctl.falhas.ativar("servico_indisponivel_503", { alvo: "lista", probabilidade: 0.16 });
    let falhas = 0;
    const N = 300;
    for (let i = 0; i < N; i++) if ((await c.get(LISTA, token)).status === 503) falhas++;
    assert.ok(falhas > N * 0.08 && falhas < N * 0.26, `esperava ~16%, veio ${falhas}/${N}`);
    ctl.falhas.desligarTodas();
  });

  it("por N requisições; por HTTP em /_controle/falhas/servico_indisponivel_503", async () => {
    const r = await fetch(`${c.portal.url}/_controle/falhas/servico_indisponivel_503`, {
      method: "POST",
      body: JSON.stringify({ requisicoes: 2, alvo: "lista" }),
    });
    assert.equal(r.status, 200);
    assert.deepEqual([await c.get(LISTA, token), await c.get(LISTA, token), await c.get(LISTA, token)].map((x) => x.status), [503, 503, 200]);
  });

  it("a manutenção em HTML segue existindo como outro modo", async () => {
    ctl.falhas.ativar("manutencao_503", { alvo: "lista" });
    const r = await c.get(LISTA, token);
    assert.equal(r.status, 503);
    assert.match(r.headers.get("content-type") ?? "", /^text\/html/);
    ctl.falhas.desligarTodas();
  });
});

describe("rota_inexistente (rota removida)", async () => {
  const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 30 });
  const ctl = c.portal.controle;
  const { token } = await c.entrar();

  it("a rota alvo responde 404 {detail: Not Found} sem cabeçalhos de limite; as outras seguem", async () => {
    ctl.falhas.ativar("rota_inexistente", { alvo: "lista" });
    const r = await c.get(LISTA, token);
    assert.equal(r.status, 404);
    assert.deepEqual(r.corpo, { detail: "Not Found" });
    assert.equal(r.headers.get("x-ratelimit-limit"), null);
    assert.equal((await c.get("/api/_/v2/painel/resumo", token)).status, 200);
    assert.equal((await c.get("/api/_/v2/entregas/RCINEXISTENTE", token)).corpo.erro, "nao_encontrado");
    ctl.falhas.desligar("rota_inexistente");
    assert.equal((await c.get(LISTA, token)).status, 200);
  });

  it("vale antes da autenticação (sem token também dá 404, não 401) e respeita `requisicoes`", async () => {
    ctl.falhas.ativar("rota_inexistente", { alvo: "lista", requisicoes: 1 });
    assert.equal((await c.pedir("GET", LISTA)).status, 404);
    assert.equal((await c.pedir("GET", LISTA)).status, 401);
  });

  it("por HTTP, no alvo `v2`", async () => {
    const r = await fetch(`${c.portal.url}/_controle/falhas/rota_inexistente`, { method: "POST", body: JSON.stringify({ alvo: "v2" }) });
    assert.equal(r.status, 200);
    assert.equal((await c.get("/api/_/v2/painel/resumo", token)).status, 404);
    assert.equal((await c.get("/api/_/conta/estado", token)).status, 200);
    ctl.falhas.desligarTodas();
  });
});

describe("cliente_nao_suportado", async () => {
  const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 30 });
  const ctl = c.portal.controle;
  const { token, cookie } = await c.entrar();

  it("toda requisição, até o login e a renovação, responde 400 mesmo com o X-RC-Client certo", async () => {
    ctl.falhas.ativar("cliente_nao_suportado");
    const respostas = [
      await c.get(LISTA, token),
      await c.pedir("POST", "/api/_/auth/sessao", { corpo: LOGIN }),
      await c.pedir("POST", "/api/_/auth/renovar", { cookie }),
      await c.get("/api/_/nada", token),
    ];
    for (const r of respostas) {
      assert.equal(r.status, 400);
      assert.equal(r.corpo.erro, "cliente_nao_suportado");
      assert.equal(typeof r.corpo.mensagem, "string");
    }
    ctl.falhas.desligar("cliente_nao_suportado");
    assert.equal((await c.get(LISTA, token)).status, 200);
  });

  it("respeita o alvo e a duração", async () => {
    ctl.falhas.ativar("cliente_nao_suportado", { alvo: "lista", duracaoMs: 5000 });
    assert.equal((await c.get(LISTA, token)).status, 400);
    assert.equal((await c.get("/api/_/v2/painel/resumo", token)).status, 200);
    ctl.avancar(5000);
    assert.equal((await c.get(LISTA, token)).status, 200);
  });
});

describe("envelope_sem_itens", async () => {
  const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 30 });
  const ctl = c.portal.controle;
  const { token } = await c.entrar();

  it("a lista responde 200 sem itens e sem total; o detalhe e o painel não mudam", async () => {
    ctl.falhas.ativar("envelope_sem_itens");
    const r = await c.get(LISTA, token);
    assert.equal(r.status, 200);
    assert.equal("itens" in r.corpo, false);
    assert.equal("total" in r.corpo, false);
    assert.equal(r.corpo.pagina, 1);
    assert.equal(r.corpo.por_pagina, 5);
    const codigo = (ctl.entregas() as any[])[0].codigo_rastreio;
    assert.equal((await c.get(`/api/_/v2/entregas/${codigo}`, token)).status, 200);
    ctl.falhas.desligar("envelope_sem_itens");
    const normal = await c.get(LISTA, token);
    assert.equal(normal.corpo.itens.length, 5);
    assert.equal(typeof normal.corpo.total, "number");
  });

  it("parâmetro inválido continua dando 400 e não consome a falha", async () => {
    ctl.falhas.ativar("envelope_sem_itens", { requisicoes: 1 });
    assert.equal((await c.get("/api/_/v2/entregas?ordenar=lixo", token)).status, 400);
    assert.equal("itens" in (await c.get(LISTA, token)).corpo, false);
    assert.equal("itens" in (await c.get(LISTA, token)).corpo, true);
  });
});

describe("descontinuacao", async () => {
  const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 30 });
  const ctl = c.portal.controle;
  const { token } = await c.entrar();

  it("a rota alvo ganha Deprecation e Sunset (padrões) e continua funcionando; as outras não", async () => {
    ctl.falhas.ativar("descontinuacao", { alvo: "lista" });
    const r = await c.get(LISTA, token);
    assert.equal(r.status, 200);
    assert.equal(r.corpo.itens.length, 5);
    assert.equal(r.headers.get("deprecation"), "true");
    assert.match(r.headers.get("sunset") ?? "", /GMT$/);
    assert.notEqual(r.headers.get("x-ratelimit-limit"), null, "os demais cabeçalhos seguem");
    const outra = await c.get("/api/_/v2/painel/resumo", token);
    assert.equal(outra.headers.get("deprecation"), null);
    assert.equal(outra.headers.get("sunset"), null);
    ctl.falhas.desligar("descontinuacao");
    assert.equal((await c.get(LISTA, token)).headers.get("deprecation"), null);
  });

  it("valores configuráveis (por HTTP) e presentes também nas respostas de erro da rota", async () => {
    const sunset = "Wed, 30 Dec 2026 12:00:00 GMT";
    const r = await fetch(`${c.portal.url}/_controle/falhas/descontinuacao`, {
      method: "POST",
      body: JSON.stringify({ alvo: "v2", deprecation: "@1796000000", sunset }),
    });
    assert.equal(r.status, 200);
    const ok = await c.get("/api/_/v2/painel/resumo", token);
    assert.equal(ok.headers.get("deprecation"), "@1796000000");
    assert.equal(ok.headers.get("sunset"), sunset);
    const erro = await c.get("/api/_/v2/entregas?ordenar=lixo", token);
    assert.equal(erro.status, 400);
    assert.equal(erro.headers.get("sunset"), sunset);
    const semAuth = await c.pedir("GET", LISTA);
    assert.equal(semAuth.status, 401);
    assert.equal(semAuth.headers.get("deprecation"), "@1796000000");
    ctl.falhas.desligarTodas();
  });
});

describe("janela de limite variável", () => {
  const OPC = { ...PROTOCOLO_MANUAL, totalGeradas: 20, limiteRequisicoes: { max: 3, janelaMs: 2000 } } as const;
  const um = (c: Awaited<ReturnType<typeof subir>>, token: string) => c.get("/api/_/v2/entregas?por_pagina=1", token);

  /** Abre uma janela e devolve o Reset (s) visto na primeira resposta e o Limit. */
  async function medirJanela(c: Awaited<ReturnType<typeof subir>>, token: string) {
    const primeira = await um(c, token);
    return { reset: Number(primeira.headers.get("x-ratelimit-reset")), limite: primeira.headers.get("x-ratelimit-limit") };
  }

  it("desligada por padrão: janela fixa de 2 s e estado sem janela variável", async () => {
    const c = await subir(OPC);
    const { token } = await c.entrar();
    assert.equal(c.portal.controle.estado().janelaVariavel, null);
    for (let i = 0; i < 5; i++) {
      assert.equal((await medirJanela(c, token)).reset, 2);
      c.portal.controle.avancar(2000);
    }
  });

  it("por opção: o Reset varia entre o mínimo e o máximo, o Limit não muda, e muda a cada N segundos", async () => {
    const c = await subir({ ...OPC, janelaVariavel: { minMs: 2000, maxMs: 13_000, mudaACadaMs: 60_000 } });
    const { token } = await c.entrar();
    const resets = new Set<number>();
    for (let periodo = 0; periodo < 30; periodo++) {
      const { reset, limite } = await medirJanela(c, token);
      assert.equal(limite, "3");
      assert.ok(reset >= 2 && reset <= 13, `reset ${reset}`);
      resets.add(reset);
      c.portal.controle.avancar(60_000);
    }
    assert.ok(resets.size >= 5, `esperava variedade, veio ${[...resets]}`);
  });

  it("a janela aberta dura o sorteio do período em que abriu", async () => {
    const c = await subir({ ...OPC, janelaVariavel: { minMs: 2000, maxMs: 13_000, mudaACadaMs: 60_000 } });
    const ctl = c.portal.controle;
    const { token } = await c.entrar();
    const dur = ctl.estado().janelaAtualMs;
    assert.ok(dur >= 2000 && dur <= 13_000);
    await um(c, token);
    ctl.avancar(dur - 1);
    const r = await um(c, token);
    assert.equal(r.headers.get("x-ratelimit-remaining"), "1", "ainda na mesma janela");
    assert.equal(r.headers.get("x-ratelimit-reset"), "1");
    ctl.avancar(1);
    assert.equal((await um(c, token)).headers.get("x-ratelimit-remaining"), "2", "nova janela");
  });

  it("a janela aberta termina como começou, mesmo que o período mude no meio dela", async () => {
    const c = await subir({ ...OPC, janelaVariavel: { minMs: 10_000, maxMs: 13_000, mudaACadaMs: 3000 } });
    const ctl = c.portal.controle;
    const { token } = await c.entrar();
    const r = await um(c, token);
    const reset0 = Number(r.headers.get("x-ratelimit-reset"));
    assert.ok(reset0 >= 10);
    ctl.avancar(4000);
    const r2 = await um(c, token);
    assert.equal(r2.headers.get("x-ratelimit-remaining"), "1");
    assert.equal(Number(r2.headers.get("x-ratelimit-reset")), reset0 - 4);
  });

  it("estourar o limite dá 429 coerente com o Reset da janela sorteada (Retry-After igual)", async () => {
    const c = await subir({ ...OPC, retryAfter: true, janelaVariavel: { minMs: 9000, maxMs: 9000, mudaACadaMs: 60_000 } });
    const { token } = await c.entrar();
    for (let i = 0; i < 3; i++) await um(c, token);
    const r = await um(c, token);
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("x-ratelimit-reset"), "9");
    assert.equal(r.headers.get("retry-after"), "9");
    c.portal.controle.avancar(9000);
    assert.equal((await um(c, token)).status, 200);
  });

  it("é reproduzível: mesma semente, mesma sequência de janelas", async () => {
    const seq = async () => {
      const c = await subir({ ...OPC, semente: 7, janelaVariavel: { minMs: 2000, maxMs: 13_000, mudaACadaMs: 30_000 } });
      const { token } = await c.entrar();
      const v: number[] = [];
      for (let i = 0; i < 8; i++) {
        v.push((await medirJanela(c, token)).reset);
        c.portal.controle.avancar(30_000);
      }
      return v;
    };
    assert.deepEqual(await seq(), await seq());
  });

  it("controle: liga e desliga em /_controle/configuracao e aparece em /_controle/estado", async () => {
    const c = await subir(OPC);
    const { token } = await c.entrar();
    const post = (corpo: unknown) => c.pedir("POST", "/_controle/configuracao", { corpo, cliente: null });
    const ligar = await post({ janelaVariavel: { minMs: 5000, maxMs: 5000, mudaACadaMs: 1000 } });
    assert.equal(ligar.status, 200);
    const estado = (await c.pedir("GET", "/_controle/estado", { cliente: null })).corpo;
    assert.deepEqual(estado.janelaVariavel, { minMs: 5000, maxMs: 5000, mudaACadaMs: 1000 });
    assert.equal(estado.janelaAtualMs, 5000);
    assert.equal((await medirJanela(c, token)).reset, 5);
    assert.equal((await post({ janelaVariavel: null })).status, 200);
    assert.equal(c.portal.controle.estado().janelaVariavel, null);
    c.portal.controle.avancar(5000);
    assert.equal((await medirJanela(c, token)).reset, 2, "volta à janela fixa");
  });

  it("valores inválidos dão 400 e não ligam nada", async () => {
    const c = await subir(OPC);
    for (const janelaVariavel of [{ minMs: 0, maxMs: 5, mudaACadaMs: 1 }, { minMs: 9000, maxMs: 2000, mudaACadaMs: 1000 }, { minMs: 1, maxMs: 2 }, "x"]) {
      const r = await c.pedir("POST", "/_controle/configuracao", { corpo: { janelaVariavel }, cliente: null });
      assert.equal(r.status, 400, JSON.stringify(janelaVariavel));
    }
    assert.equal(c.portal.controle.estado().janelaVariavel, null);
  });
});
