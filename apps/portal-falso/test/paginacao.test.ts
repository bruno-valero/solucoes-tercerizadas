/**
 * O princípio de paginação de docs/modelo.md (seção 5), provado contra o portal falso:
 *
 *   Paginar por offset em ordem DECRESCENTE de um campo que só cresce.
 *
 * Lemos a lista página a página, como o coletor faz, e ENTRE as páginas a simulação muda (entregas
 * novas, status avançando). Por que funciona: uma entrega criada ou atualizada recebe o maior
 * `k` e vai para a posição 1, uma página que já foi lida; todas as outras DESCEM uma posição. Um
 * item ainda não lido só desce, nunca sobe para uma página já lida. O pior que acontece é uma
 * duplicata (o último item de uma página reaparece como o primeiro da próxima).
 *
 * Saltos só ocorrem quando um item SOBE na lista:
 *   - em ordem crescente (o item atualizado sai do começo e vai para o fim: contraexemplo);
 *   - com uma remoção acima do cursor;
 *   - com um `atualizado_em` que regride (ocorrência retroativa que respeita a I4);
 *   - com empates de `k` ordenados de forma instável (modo `empates: "instavel"`).
 *
 * A única entrega que a leitura decrescente pode não ver é a que MUDOU durante a leitura: ela foi
 * para o topo, que já tinha sido lido. Essa é a mudança que o incremental (`atualizado_desde`) e a
 * reconciliação cobrem; nenhuma entrega INTACTA é pulada.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { subir, type Cliente } from "../apoio/ajuda.ts";

const MIN = 60_000;
const DIA = 24 * 3_600_000;

interface Leitura {
  /** Códigos na ordem em que chegaram (com repetição). */
  vistos: string[];
  distintos: Set<string>;
}

/**
 * Lê a lista inteira, uma página por vez, e chama `entre(pagina)` depois de cada uma. Para quando a
 * página lida é a última segundo a PRÓPRIA resposta (`total_paginas` muda se a lista cresce).
 */
async function ler(c: Cliente, token: string, ordenar: string, porPagina: number, entre: (pagina: number) => void | Promise<void>): Promise<Leitura> {
  const vistos: string[] = [];
  for (let pagina = 1; ; pagina++) {
    const r = await c.get(`/api/_/v2/entregas?ordenar=${ordenar}&pagina=${pagina}&por_pagina=${porPagina}`, token);
    assert.equal(r.status, 200);
    vistos.push(...r.corpo.itens.map((i: any) => i.codigo_rastreio));
    if (pagina >= r.corpo.total_paginas) break;
    await entre(pagina);
  }
  return { vistos, distintos: new Set(vistos) };
}

const instantaneo = (c: Cliente) => new Map((c.portal.controle.entregas() as any[]).map((e) => [e.codigo_rastreio as string, e]));

/** O que a simulação faz entre as páginas: entregas novas e o tempo andando (status avançam). */
function mudar(c: Cliente) {
  c.portal.controle.criarEntrega();
  c.portal.controle.criarEntrega();
  c.portal.controle.avancar(7 * MIN);
}

describe("lista decrescente com os dados mudando entre as páginas", async () => {
  const c = await subir({ totalGeradas: 400 });
  const { token } = await c.entrar();

  it("-criado_em: nenhuma entrega é pulada; só há duplicatas", async () => {
    const antes = instantaneo(c);
    const leitura = await ler(c, token, "-criado_em", 10, () => mudar(c));
    const faltando = [...antes.keys()].filter((codigo) => !leitura.distintos.has(codigo));
    assert.deepEqual(faltando, [], "toda entrega que existia no início apareceu");
    assert.ok(instantaneo(c).size > antes.size + 50, "a simulação criou entregas durante a leitura");
    assert.ok(leitura.vistos.length > leitura.distintos.size, "as entregas novas empurram as antigas e geram duplicatas");
  });

  it("-atualizado_em: nenhuma entrega INTACTA é pulada; só as que mudaram durante a leitura podem faltar", async () => {
    const antes = instantaneo(c);
    const leitura = await ler(c, token, "-atualizado_em", 10, () => mudar(c));
    const depois = instantaneo(c);
    const faltando = [...antes.keys()].filter((codigo) => !leitura.distintos.has(codigo));
    for (const codigo of faltando) {
      // Quem faltou foi para o topo (já lido) porque mudou: o incremental o pega na volta.
      assert.notEqual(depois.get(codigo).atualizado_em, antes.get(codigo).atualizado_em, `${codigo} foi pulada sem ter mudado`);
    }
    const intactas = [...antes.keys()].filter((codigo) => depois.get(codigo).atualizado_em === antes.get(codigo).atualizado_em);
    assert.ok(intactas.length > 300, "a maioria das entregas ficou como estava");
    assert.ok(intactas.every((codigo) => leitura.distintos.has(codigo)), "toda entrega intacta apareceu");
    assert.ok(leitura.vistos.length >= leitura.distintos.size);
  });

  it("a mudança que o -atualizado_em deixa passar aparece no incremental (atualizado_desde = marca do início)", async () => {
    const marca = c.portal.controle.estado().agoraSimulada;
    const antes = instantaneo(c);
    const leitura = await ler(c, token, "-atualizado_em", 10, () => mudar(c));
    const faltando = [...antes.keys()].filter((codigo) => !leitura.distintos.has(codigo));
    const incremental = new Set<string>();
    for (let pagina = 1; ; pagina++) {
      const r = await c.get(`/api/_/v2/entregas?ordenar=atualizado_em&atualizado_desde=${encodeURIComponent(marca)}&pagina=${pagina}&por_pagina=50`, token);
      for (const i of r.corpo.itens) incremental.add(i.codigo_rastreio);
      if (pagina >= r.corpo.total_paginas) break;
    }
    for (const codigo of faltando) assert.ok(incremental.has(codigo), `${codigo} faltou na lista e não veio no incremental`);
    for (const codigo of antes.keys()) assert.ok(leitura.distintos.has(codigo) || incremental.has(codigo));
  });
});

describe("saltos: quando um item SOBE na lista", async () => {
  /** Primeira entrega da página 2 numa leitura sem mudanças: a que um salto faria desaparecer. */
  const primeiraDaPagina2 = async (c: Cliente, token: string, ordenar: string, porPagina: number) => {
    const r = await c.get(`/api/_/v2/entregas?ordenar=${ordenar}&pagina=2&por_pagina=${porPagina}`, token);
    return r.corpo.itens[0].codigo_rastreio as string;
  };

  it("contraexemplo: em ordem CRESCENTE, atualizar um item já lido pula o primeiro da página seguinte", async () => {
    const c = await subir({ totalGeradas: 200 });
    const { token } = await c.entrar();
    const pulado = await primeiraDaPagina2(c, token, "atualizado_em", 10);
    const lidos: string[] = [];
    const pagina1 = (await c.get("/api/_/v2/entregas?ordenar=atualizado_em&pagina=1&por_pagina=10", token)).corpo.itens;
    lidos.push(...pagina1.map((i: any) => i.codigo_rastreio));
    // Entre as páginas, uma entrega já lida muda: recebe o maior atualizado_em e vai para o FIM.
    // Todas as seguintes SOBEM uma posição, e a primeira da página 2 cai na página 1, já lida.
    c.portal.controle.dados.statusNovo({ codigo: lidos[0] as string });
    for (let pagina = 2; ; pagina++) {
      const r = await c.get(`/api/_/v2/entregas?ordenar=atualizado_em&pagina=${pagina}&por_pagina=10`, token);
      lidos.push(...r.corpo.itens.map((i: any) => i.codigo_rastreio));
      if (pagina >= r.corpo.total_paginas) break;
    }
    assert.ok(!lidos.slice(10).includes(pulado), "a primeira da página 2 nunca chegou, sem ter mudado");
    assert.ok(lidos.includes(lidos[0] as string));
    assert.ok(new Set(lidos).size < c.portal.controle.estado().entregas, "a autoverificação (distintos x total) denuncia o salto");
  });

  it("o mesmo evento em ordem DECRESCENTE não pula nada (e uma entrega nova só gera duplicata)", async () => {
    const c = await subir({ totalGeradas: 200 });
    const { token } = await c.entrar();
    const lidos: string[] = [];
    const pagina1 = (await c.get("/api/_/v2/entregas?ordenar=-atualizado_em&pagina=1&por_pagina=10", token)).corpo.itens;
    lidos.push(...pagina1.map((i: any) => i.codigo_rastreio));
    c.portal.controle.dados.statusNovo({ codigo: lidos[4] as string }); // já lida: só sobe para o topo
    c.portal.controle.criarEntrega(); // nova: empurra todas as outras uma posição para baixo
    for (let pagina = 2; ; pagina++) {
      const r = await c.get(`/api/_/v2/entregas?ordenar=-atualizado_em&pagina=${pagina}&por_pagina=10`, token);
      lidos.push(...r.corpo.itens.map((i: any) => i.codigo_rastreio));
      if (pagina >= r.corpo.total_paginas) break;
    }
    assert.equal(new Set(lidos).size, c.portal.controle.estado().entregas - 1, "só a entrega nova (acima do cursor) não foi lida");
    assert.ok(lidos.length > new Set(lidos).size, "o último da página 1 reapareceu na página 2");
  });

  it("remoção acima do cursor: o primeiro da página seguinte sobe e é pulado", async () => {
    const c = await subir({ totalGeradas: 200 });
    const { token } = await c.entrar();
    const pulado = await primeiraDaPagina2(c, token, "-criado_em", 10);
    const pagina1 = (await c.get("/api/_/v2/entregas?ordenar=-criado_em&pagina=1&por_pagina=10", token)).corpo.itens;
    c.portal.controle.dados.removerEntrega({ codigo: pagina1[3].codigo_rastreio });
    const pagina2 = (await c.get("/api/_/v2/entregas?ordenar=-criado_em&pagina=2&por_pagina=10", token)).corpo.itens;
    assert.ok(!pagina2.some((i: any) => i.codigo_rastreio === pulado), "subiu para a página 1 (já lida)");
  });

  it("ocorrência retroativa (I4): atualizado_em REGRIDE, o item desce e um vizinho é pulado", async () => {
    const c = await subir({ totalGeradas: 300 });
    const { token } = await c.entrar();
    const pulado = await primeiraDaPagina2(c, token, "-atualizado_em", 10);
    const pagina1 = (await c.get("/api/_/v2/entregas?ordenar=-atualizado_em&pagina=1&por_pagina=10", token)).corpo.itens;
    // A entrega do topo (em andamento) recua 6 dias: sai da página 1 e cai bem lá embaixo.
    c.portal.controle.dados.ocorrenciaRetroativa({ codigo: pagina1[0].codigo_rastreio, retroativoMs: 6 * DIA });
    const pagina2 = (await c.get("/api/_/v2/entregas?ordenar=-atualizado_em&pagina=2&por_pagina=10", token)).corpo.itens;
    assert.ok(!pagina2.some((i: any) => i.codigo_rastreio === pulado), "o campo deixou de só crescer; o princípio não vale mais");
  });
});

describe("empates instáveis: a decrescente também pode saltar", () => {
  /**
   * Por que salta: com empate em `k` e sem desempate estável, a ordem DENTRO do grupo empatado pode
   * ser diferente em cada requisição. Se o grupo atravessa a fronteira de duas páginas, a página N
   * mostra os primeiros membros de uma ordem e a página N+1 começa de outra: alguns membros saem
   * duas vezes (duplicata) e outros nunca (salto), sem que nada tenha mudado nos dados. O
   * `ORDER BY k DESC` do banco real não promete desempate; os 10 itens validados não tinham empate.
   */
  const lerTudo = async (c: Cliente, token: string, ordenar: string) => (await ler(c, token, ordenar, 7, () => {})).distintos;

  it("com os dados PARADOS, a leitura pula entregas (e a autoverificação distintos x total acusa)", async () => {
    for (const ordenar of ["-criado_em", "-atualizado_em"]) {
      let comSalto = 0;
      for (const semente of [1, 2, 3, 4, 5]) {
        const c = await subir({ totalGeradas: 300, empates: "instavel", semente });
        const { token } = await c.entrar();
        const total = c.portal.controle.estado().entregas;
        const distintos = await lerTudo(c, token, ordenar);
        assert.ok(distintos.size <= total);
        if (distintos.size < total) {
          comSalto++;
          // Quem sumiu pertence a um grupo de empate: tem outra entrega com o mesmo criado_em.
          const todas = c.portal.controle.entregas() as any[];
          const porCriacao = new Map<string, number>();
          for (const e of todas) porCriacao.set(e.criado_em, (porCriacao.get(e.criado_em) ?? 0) + 1);
          for (const e of todas) if (!distintos.has(e.codigo_rastreio)) assert.ok((porCriacao.get(e.criado_em) ?? 0) > 1, `${e.codigo_rastreio} não empata e sumiu`);
        }
      }
      assert.ok(comSalto >= 3, `${ordenar}: esperava saltos em várias sementes, vieram ${comSalto}`);
    }
  });

  it("sem empates (padrão), a mesma leitura nunca pula nada", async () => {
    for (const semente of [1, 2, 3]) {
      const c = await subir({ totalGeradas: 300, semente });
      const { token } = await c.entrar();
      const distintos = await lerTudo(c, token, "-criado_em");
      assert.equal(distintos.size, c.portal.controle.estado().entregas);
    }
  });
});
