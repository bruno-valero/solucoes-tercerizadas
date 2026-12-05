/** Lista de entregas: paginação, recorte de por_pagina, ordenações, filtros e `atualizado_desde`. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { subir } from "../apoio/ajuda.ts";

const c = await subir({ totalGeradas: 600 });
const { token } = await c.entrar();
const todas = () => c.portal.controle.entregas() as any[];
const lista = (consulta: string) => c.get(`/api/_/v2/entregas${consulta}`, token);
const ms = (s: string) => Date.parse(s);

/** Lê todas as páginas (de 50) de uma consulta, em sequência, como o coletor faria. */
async function colherTodas(consulta: string): Promise<any[]> {
  const itens: any[] = [];
  for (let p = 1; ; p++) {
    const r = await lista(`?${consulta}&pagina=${p}&por_pagina=50`);
    itens.push(...r.corpo.itens);
    if (p >= r.corpo.total_paginas) return itens;
  }
}

describe("paginação", () => {
  it("o padrão é 20 por página e o envelope tem as 5 chaves", async () => {
    const r = await lista("");
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.corpo), ["itens", "pagina", "por_pagina", "total", "total_paginas"]);
    assert.equal(r.corpo.por_pagina, 20);
    assert.equal(r.corpo.itens.length, 20);
    assert.equal(r.corpo.pagina, 1);
    assert.equal(r.corpo.total, todas().length);
    assert.equal(r.corpo.total_paginas, Math.ceil(todas().length / 20));
  });

  it("por_pagina=100 é recortado em silêncio para 50, sem erro", async () => {
    const r = await lista("?por_pagina=100");
    assert.equal(r.status, 200);
    assert.equal(r.corpo.por_pagina, 50);
    assert.equal(r.corpo.itens.length, 50);
    assert.equal(r.corpo.total_paginas, Math.ceil(r.corpo.total / 50));
    assert.equal((await lista("?por_pagina=51")).corpo.por_pagina, 50);
    assert.equal((await lista("?por_pagina=50")).corpo.por_pagina, 50);
    assert.equal((await lista("?por_pagina=8")).corpo.itens.length, 8);
  });

  it("as páginas, lidas em sequência, cobrem cada entrega uma única vez", async () => {
    const vistos = (await colherTodas("")).map((i) => i.codigo_rastreio);
    assert.equal(new Set(vistos).size, vistos.length);
    assert.equal(vistos.length, todas().length);
  });

  it("página além do fim devolve itens vazios, mantendo o total", async () => {
    const r = await lista("?pagina=9999");
    assert.deepEqual(r.corpo.itens, []);
    assert.equal(r.corpo.total, todas().length);
  });
});

describe("ordenação", () => {
  const colher = (ordenar: string) => colherTodas(`ordenar=${ordenar}`);

  it("padrão é -criado_em", async () => {
    const padrao = (await lista("?por_pagina=50")).corpo.itens;
    const explicita = (await lista("?por_pagina=50&ordenar=-criado_em")).corpo.itens;
    assert.deepEqual(padrao, explicita);
  });

  // "Sem empates" vale SÓ no modo padrão (`empates: "nenhum"`), que imita os 10 itens validados no real.
  // Com `empates: "instavel"` os empates existem de propósito (veja `empates.test.ts`).
  it("-criado_em é decrescente e, no modo padrão, sem empates", async () => {
    const itens = await colher("-criado_em");
    for (let i = 1; i < itens.length; i++) assert.ok(ms(itens[i - 1].criado_em) > ms(itens[i].criado_em), `empate ou inversão em ${i}`);
  });

  it("-atualizado_em é decrescente", async () => {
    const itens = await colher("-atualizado_em");
    assert.equal(itens.length, todas().length);
    for (let i = 1; i < itens.length; i++) assert.ok(ms(itens[i - 1].atualizado_em) >= ms(itens[i].atualizado_em));
  });

  it("atualizado_em é crescente", async () => {
    const itens = await colher("atualizado_em");
    for (let i = 1; i < itens.length; i++) assert.ok(ms(itens[i - 1].atualizado_em) <= ms(itens[i].atualizado_em));
    const decrescente = await colher("-atualizado_em");
    assert.equal(itens[0].atualizado_em, decrescente.at(-1).atualizado_em);
  });

  it("ordenar desconhecido é recusado", async () => {
    const r = await lista("?ordenar=peso_kg");
    assert.equal(r.status, 400);
  });
});

describe("filtros", () => {
  it("status e uf_destino", async () => {
    const esperadas = todas().filter((e) => e.status === "entregue" && e.destinatario.uf === "SP");
    const r = await lista("?status=entregue&uf_destino=SP&por_pagina=50");
    assert.equal(r.corpo.total, esperadas.length);
    assert.ok(r.corpo.itens.every((i: any) => i.status === "entregue" && i.destinatario.uf === "SP"));
    assert.equal((await lista("?status=nao_existe")).corpo.total, 0);
  });

  it("busca por código, nota fiscal, pedido e destinatário (sem diferenciar caixa e acentos)", async () => {
    const e = todas().find((x) => /[ãáéíóúçâê]/i.test(x.destinatario.nome)) ?? todas()[0];
    const porCodigo = await lista(`?busca=${e.codigo_rastreio.toLowerCase()}`);
    assert.deepEqual(porCodigo.corpo.itens.map((i: any) => i.codigo_rastreio), [e.codigo_rastreio]);
    const porNota = await lista(`?busca=${e.nota_fiscal}&por_pagina=50`);
    assert.ok(porNota.corpo.itens.some((i: any) => i.codigo_rastreio === e.codigo_rastreio));
    const porPedido = await lista(`?busca=${e.pedido_cliente}&por_pagina=50`);
    assert.ok(porPedido.corpo.itens.some((i: any) => i.codigo_rastreio === e.codigo_rastreio), "a tela anuncia busca por pedido");
    const semAcento = e.destinatario.nome.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
    const porNome = await lista(`?busca=${encodeURIComponent(semAcento)}&por_pagina=50`);
    assert.ok(porNome.corpo.itens.some((i: any) => i.codigo_rastreio === e.codigo_rastreio));
    assert.ok(porNome.corpo.itens.every((i: any) => i.destinatario.nome.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().includes(semAcento)));
  });
});

describe("atualizado_desde", () => {
  // Uma entrega cuja atualização cai exatamente num minuto cheio, para provar que o filtro é inclusivo.
  const alvo = todas().find((e) => e.atualizado_em.slice(17, 19) === "00");
  assert.ok(alvo, "a simulação deveria ter uma atualização em minuto cheio");
  const T: string = alvo.atualizado_em; // 2026-12-04T21:14:00-03:00
  const minutos = T.slice(0, 16); // 2026-12-04T21:14
  const utc = new Date(ms(T)).toISOString(); // 2026-12-05T00:14:00.000Z
  const esperados = todas()
    .filter((e) => ms(e.atualizado_em) >= ms(T))
    .map((e) => e.codigo_rastreio)
    .sort();

  const formatos: [string, string][] = [
    ["ISO com fuso", T],
    ["sem fuso (lido como -03:00)", T.slice(0, 19)],
    ["UTC com Z", utc],
    ["só minutos (como a tela envia)", minutos],
  ];

  for (const [nome, valor] of formatos) {
    it(`é inclusivo e aceita ${nome}`, async () => {
      const codigos: string[] = [];
      let p = 1;
      for (;;) {
        const r = await lista(`?atualizado_desde=${encodeURIComponent(valor)}&ordenar=atualizado_em&por_pagina=50&pagina=${p}`);
        assert.equal(r.status, 200);
        assert.equal(r.corpo.total, esperados.length);
        codigos.push(...r.corpo.itens.map((i: any) => i.codigo_rastreio));
        if (p++ >= r.corpo.total_paginas) break;
      }
      assert.deepEqual(codigos.slice().sort(), esperados);
      assert.ok(codigos.includes(alvo.codigo_rastreio), "o item exatamente no limite precisa entrar");
    });
  }

  it("um segundo depois, a entrega no limite sai", async () => {
    const seguinte = new Date(ms(T) + 1000).toISOString();
    const r = await lista(`?atualizado_desde=${encodeURIComponent(seguinte)}&por_pagina=50&ordenar=atualizado_em`);
    assert.ok(!r.corpo.itens.some((i: any) => i.codigo_rastreio === alvo.codigo_rastreio));
    assert.equal(r.corpo.total, todas().filter((e) => ms(e.atualizado_em) > ms(T)).length);
  });

  it("o + do fuso sem codificação (que chega como espaço) também é entendido", async () => {
    const r = await lista(`?atualizado_desde=${T.slice(0, 19)}+00:00&por_pagina=1`);
    assert.equal(r.status, 200);
    assert.equal(r.corpo.total, todas().filter((e) => ms(e.atualizado_em) >= ms(T.slice(0, 19) + "Z")).length);
  });

  it("valor que não é data é recusado", async () => {
    assert.equal((await lista("?atualizado_desde=ontem")).status, 400);
  });
});

describe("detalhe", () => {
  it("devolve a entrega com as ocorrências em ordem", async () => {
    const codigo = todas()[0].codigo_rastreio;
    const r = await c.get(`/api/_/v2/entregas/${codigo}`, token);
    assert.equal(r.status, 200);
    assert.equal(r.corpo.codigo_rastreio, codigo);
    assert.ok(Array.isArray(r.corpo.ocorrencias) && r.corpo.ocorrencias.length >= 1);
  });

  it("código inexistente dá 404 nao_encontrado", async () => {
    const r = await c.get("/api/_/v2/entregas/NAO-EXISTE", token);
    assert.equal(r.status, 404);
    assert.deepEqual(r.corpo, { erro: "nao_encontrado", mensagem: "Entrega não encontrada." });
  });
});
