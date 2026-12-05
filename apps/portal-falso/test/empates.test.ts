/** Modo `empates: "instavel"`: grupos com o mesmo criado_em e atualizado_em, em ordem que varia entre requisições. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ehFinal, subir } from "../apoio/ajuda.ts";

const HORA = 3_600_000;

/** Entregas agrupadas pelo valor de `campo`; só os grupos com mais de um membro. */
function grupos(entregas: any[], campo: "criado_em" | "atualizado_em"): any[][] {
  const mapa = new Map<string, any[]>();
  for (const e of entregas) mapa.set(e[campo], [...(mapa.get(e[campo]) ?? []), e]);
  return [...mapa.values()].filter((g) => g.length > 1);
}

describe("modo padrão: sem empates", async () => {
  const c = await subir({ totalGeradas: 600, semente: 3 });

  it("nenhuma entrega empata em criado_em (como nos 10 itens validados no real)", () => {
    assert.deepEqual(grupos(c.portal.controle.entregas() as any[], "criado_em"), []);
  });

  it("a ordem é a mesma em toda requisição", async () => {
    const { token } = await c.entrar();
    const a = (await c.get("/api/_/v2/entregas?ordenar=-atualizado_em&por_pagina=50", token)).corpo.itens;
    const b = (await c.get("/api/_/v2/entregas?ordenar=-atualizado_em&por_pagina=50", token)).corpo.itens;
    assert.deepEqual(a, b);
  });
});

describe("empates instáveis", async () => {
  const c = await subir({ totalGeradas: 600, semente: 3, empates: "instavel" });
  const { token } = await c.entrar();
  const todas = () => c.portal.controle.entregas() as any[];

  it("o total de entregas é o pedido, e há grupos com o mesmo criado_em E o mesmo atualizado_em", () => {
    assert.ok(todas().length > 600);
    const g = grupos(todas(), "criado_em");
    assert.ok(g.length > 20, `grupos de criado_em: ${g.length}`);
    assert.ok(g.some((x) => x.length >= 3), "há grupos de 3 ou mais");
    for (const grupo of g) {
      assert.equal(new Set(grupo.map((e) => e.atualizado_em)).size, 1, "o grupo também empata em atualizado_em");
      assert.equal(new Set(grupo.map((e) => e.status)).size, 1);
      assert.equal(new Set(grupo.map((e) => e.codigo_rastreio)).size, grupo.length, "códigos distintos");
    }
    assert.ok(grupos(todas(), "atualizado_em").length >= g.length);
  });

  it("o empate sobrevive ao tempo (os membros andam juntos) e a I4 continua valendo", () => {
    c.portal.controle.avancar(2 * HORA);
    c.portal.controle.avancar(3 * HORA);
    const g = grupos(todas(), "criado_em");
    assert.ok(g.length > 20);
    for (const grupo of g) assert.equal(new Set(grupo.map((e) => e.atualizado_em)).size, 1);
    for (const e of todas()) assert.equal(e.atualizado_em, e.ocorrencias.at(-1).ocorrido_em);
  });

  it("uma mutação em um membro quebra o empate dele", async () => {
    const x = await subir({ totalGeradas: 600, semente: 3, empates: "instavel" });
    const entregas = () => x.portal.controle.entregas() as any[];
    const grupo = grupos(entregas(), "criado_em").find((g) => g.every((e) => !ehFinal(e.status)));
    assert.ok(grupo, "o início da simulação tem um grupo ainda em andamento");
    x.portal.controle.dados.statusNovo({ codigo: grupo[0].codigo_rastreio });
    const atual = entregas().filter((e) => e.criado_em === grupo[0].criado_em);
    assert.ok(new Set(atual.map((e) => e.atualizado_em)).size > 1);
  });

  it("a ordem dentro do grupo varia entre requisições, mas a ordem entre grupos é sempre decrescente", async () => {
    const ordens = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const itens = (await c.get("/api/_/v2/entregas?ordenar=-criado_em&por_pagina=50", token)).corpo.itens;
      ordens.add(itens.map((e: any) => e.codigo_rastreio).join());
      for (let j = 1; j < itens.length; j++) assert.ok(Date.parse(itens[j - 1].criado_em) >= Date.parse(itens[j].criado_em));
    }
    assert.ok(ordens.size > 1, "a mesma consulta devolveu sempre a mesma ordem");
    // Mesmo conjunto de itens: embaralhar não perde nem inventa entregas.
    const conjuntos = new Set([...ordens].map((o) => o.split(",").sort().join()));
    assert.equal(conjuntos.size, 1);
  });

  it("vale também para -atualizado_em e atualizado_em", async () => {
    for (const ordenar of ["-atualizado_em", "atualizado_em"]) {
      const ordens = new Set<string>();
      for (let i = 0; i < 12; i++) {
        const itens = (await c.get(`/api/_/v2/entregas?ordenar=${ordenar}&por_pagina=50`, token)).corpo.itens;
        ordens.add(itens.map((e: any) => e.codigo_rastreio).join());
      }
      assert.ok(ordens.size > 1, ordenar);
    }
  });

  it("é determinístico: mesma semente, mesma sequência de ordens (semente + contador por requisição)", async () => {
    const sequencia = async (semente: number) => {
      const x = await subir({ totalGeradas: 300, semente, empates: "instavel" });
      const { token: t } = await x.entrar();
      const saida: string[] = [];
      for (let i = 0; i < 6; i++) saida.push((await x.get("/api/_/v2/entregas?por_pagina=50", t)).corpo.itens.map((e: any) => e.codigo_rastreio).join());
      return saida;
    };
    assert.deepEqual(await sequencia(9), await sequencia(9));
    assert.notDeepEqual(await sequencia(9), await sequencia(10));
  });
});
