/**
 * Etapa 9: a varredura de reconciliação sob falhas e concorrência. Página que falha é retomada no
 * mesmo offset, reinício retoma a mesma varredura, entrega criada ou removida durante a leitura não
 * gera ausência falsa, latência não atrasa o incremental, e a varredura longa demais é descartada.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { OpcoesColetor } from "../src/coletor.ts";
import type { OpcoesPortalFalso } from "../../portal-falso/src/index.ts";
import {
  ausentes,
  comReconciliacao,
  criarAmbiente,
  divergencias,
  esperarAte,
  esperarConvergencia,
  esperarFilaVazia,
  esperarVarredura,
  estadoVarredura,
  pedirVarredura,
  PULAR,
  rodarColetor,
  VARREDURA_LENTA,
  type Ambiente,
} from "./apoio.ts";

/** Carga, primeira varredura e fila vazia; depois `corpo` (com o coletor rodando). */
async function cenario(
  corpo: (amb: Ambiente, primeira: number, coletor: { parar(): Promise<void> }) => Promise<void>,
  { portal = {}, coletor = VARREDURA_LENTA }: { portal?: OpcoesPortalFalso; coletor?: Partial<OpcoesColetor> } = {},
): Promise<void> {
  const amb = await criarAmbiente({ totalGeradas: 150, ...portal });
  let c = rodarColetor(amb, coletor);
  const controle = { parar: () => c.parar(), reiniciar: () => (c = rodarColetor(amb, coletor)) };
  try {
    await esperarConvergencia(amb);
    const r = await esperarVarredura(amb, 0);
    assert.equal(r.ausentes_marcadas, 0);
    await esperarFilaVazia(amb);
    await corpo(amb, r.varredura, controle as never);
  } catch (e) {
    console.log(amb.log.linhas.filter((l) => !/\[detalhes\] \d/.test(l)).slice(-40).join("\n"));
    throw e;
  } finally {
    try { await c.parar(); } finally { await amb.fechar(); }
  }
}

/** Pede uma varredura e espera ela estar lendo depois do offset `minimo`. */
async function noMeioDaVarredura(amb: Ambiente, minimo = 30): Promise<number> {
  await pedirVarredura(amb);
  let id = 0;
  await esperarAte(async () => {
    const e = await estadoVarredura(amb);
    id = e.varredura_id;
    return e.varredura_etapa === "lendo" && (e.varredura_offset ?? 0) >= minimo;
  }, 15_000, `varredura lendo, offset ≥ ${minimo}`);
  return id;
}

const maisRecente = (amb: Ambiente) =>
  amb.portal.controle.entregas().sort((a, b) => Date.parse(b.criado_em as string) - Date.parse(a.criado_em as string))[0]!.codigo_rastreio as string;

describe("reconciliação: varredura sob falhas e concorrência", { skip: PULAR }, () => {
  it("entrega criada durante a varredura não vira candidata", async () => {
    await cenario(async (amb, primeira) => {
      await noMeioDaVarredura(amb);
      const criada = amb.portal.controle.criarEntrega().codigo_rastreio as string;
      const r = await esperarVarredura(amb, primeira);
      assert.equal(r.candidatas, 0);
      assert.deepEqual(await ausentes(amb), []);
      const [l] = await amb.banco.sql`select 1 from entregas where codigo_rastreio = ${criada}`;
      assert.ok(l, "gravada (pelo incremental)");
    });
  });

  it("remoção acima do cursor durante a varredura: nenhuma ausência falsa; a próxima varredura marca a removida", async () => {
    await cenario(async (amb, primeira) => {
      const id = await noMeioDaVarredura(amb);
      const removida = maisRecente(amb); // página 1, já lida nesta varredura
      amb.portal.controle.dados.removerEntrega({ codigo: removida });
      const r = await esperarVarredura(amb, primeira);
      assert.equal(r.varredura, id);
      assert.equal(r.completa, true, "a autoverificação (passada complementar se preciso) completou");
      assert.deepEqual(await ausentes(amb), [], "vista nesta varredura antes de sumir: ainda não é candidata");
      await pedirVarredura(amb);
      await esperarVarredura(amb, r.varredura);
      assert.deepEqual(await ausentes(amb), [removida]);
      await esperarFilaVazia(amb);
      assert.deepEqual(await divergencias(amb), []);
    });
  });

  for (const semente of [3, 5]) {
    it(`empates instáveis (semente ${semente}): varredura completa, nenhuma ausência falsa`, async () => {
      await cenario(
        async (amb, primeira) => {
          await pedirVarredura(amb);
          const r = await esperarVarredura(amb, primeira);
          assert.equal(r.completa, true);
          assert.equal(r.candidatas, 0);
          assert.deepEqual(await ausentes(amb), []);
          // Os empates causaram saltos de fato (sem eles o teste passaria por acidente).
          assert.ok(amb.log.linhas.some((l) => /passada complementar/.test(l)), "houve passada complementar (fase A ou varredura)");
        },
        { portal: { empates: "instavel", semente } },
      );
    });
  }

  it("500 e 503 (16%) durante a varredura: retoma no mesmo offset e id, conclui, ausentes corretas", async () => {
    await cenario(async (amb, primeira) => {
      const removida = amb.portal.controle.entregas()[40]!.codigo_rastreio as string;
      amb.portal.controle.dados.removerEntrega({ codigo: removida });
      const id = await noMeioDaVarredura(amb, 20);
      // Toda requisição da lista falha por 1,5 s: o incremental e as páginas da varredura (cada página
      // esgota as tentativas do cliente e sobe para o backoff do laço). Durante a falha, o offset da
      // varredura não anda; depois, a mesma página é relida.
      amb.portal.controle.falhas.ativar("erro_500", { alvo: "lista", probabilidade: 1, duracaoMs: 1_500 });
      await new Promise((ok) => setTimeout(ok, 300)); // a página que já estava em voo termina
      const offsets = new Set<number>();
      const fim = Date.now() + 1_000;
      while (Date.now() < fim) {
        const e = await estadoVarredura(amb);
        assert.equal(e.varredura_etapa, "lendo");
        offsets.add(e.varredura_offset ?? -1);
        await new Promise((ok) => setTimeout(ok, 50));
      }
      assert.equal(offsets.size, 1, `offset parado durante a falha: ${[...offsets].join(", ")}`);
      const falhas = amb.log.linhas.filter((l) => /\[coletor\] lista: .*o ciclo tenta de novo/.test(l)).length;
      assert.ok(falhas >= 2, `páginas e ciclos falharam e voltaram ao laço (${falhas})`);
      amb.portal.controle.falhas.ativar("servico_indisponivel_503", { alvo: ["lista", "detalhe"], probabilidade: 0.16, duracaoMs: 4_000 });
      const r = await esperarVarredura(amb, primeira, 60_000);
      assert.equal(r.varredura, id, "a mesma varredura, sem recomeçar");
      assert.equal(r.completa, true);
      const [{ varredura_passadas_complementares: passadas }] = await amb.banco.sql<{ varredura_passadas_complementares: number }[]>`
        select varredura_passadas_complementares from estado_coletor`;
      assert.equal(passadas, 0, "nenhuma página pulada: a autoverificação passou de primeira");
      assert.deepEqual(await ausentes(amb), [removida]);
      await esperarFilaVazia(amb);
      assert.deepEqual(await divergencias(amb), []);
    });
  });

  it("reinício no meio da varredura: mesmo varredura_id, retoma pelo offset", async () => {
    await cenario(async (amb, primeira, coletor) => {
      const removida = amb.portal.controle.entregas()[10]!.codigo_rastreio as string;
      amb.portal.controle.dados.removerEntrega({ codigo: removida });
      const id = await noMeioDaVarredura(amb, 40);
      await coletor.parar();
      const antes = await estadoVarredura(amb);
      assert.equal(antes.varredura_etapa, "lendo");
      const linha = amb.log.linhas.length;
      (coletor as unknown as { reiniciar(): void }).reiniciar();
      const r = await esperarVarredura(amb, primeira);
      assert.equal(r.varredura, id);
      assert.ok(amb.log.linhas.slice(linha).some((l) => l.includes(`retomando a varredura ${id} (etapa lendo, offset ${antes.varredura_offset})`)));
      assert.ok(!amb.log.linhas.slice(linha).some((l) => /varredura \d+ começando/.test(l)), "não começou outra");
      assert.deepEqual(await ausentes(amb), [removida]);
    });
  });

  it("latência na lista durante a varredura: o incremental segue no prazo (a varredura cede a vez)", async () => {
    await cenario(async (amb) => {
      amb.portal.controle.falhas.ativar("latencia", { alvo: "lista", ms: 150 });
      await noMeioDaVarredura(amb, 10);
      const ciclos: number[] = [];
      while ((await estadoVarredura(amb)).varredura_etapa === "lendo") {
        const [e] = await amb.banco.sql<{ ultimo_ciclo_em: Date }[]>`select ultimo_ciclo_em from estado_coletor`;
        const t = e!.ultimo_ciclo_em.getTime();
        if (ciclos.at(-1) !== t) ciclos.push(t);
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.ok(ciclos.length >= 3, `ciclos do incremental durante a leitura: ${ciclos.length}`);
      const maior = Math.max(...ciclos.slice(1).map((t, i) => t - ciclos[i]!));
      // Intervalo do incremental (≤ 250 ms) + uma página da varredura (≥ 150 ms) + o próprio ciclo (≥ 150 ms).
      assert.ok(maior < 1_500, `maior intervalo entre ciclos: ${maior} ms`);
    });
  });
});

describe("reconciliação: descarte", { skip: PULAR }, () => {
  it("varredura que passa do tempo máximo é descartada sem marcar nada; a próxima espera o intervalo", async () => {
    const amb = await criarAmbiente({ totalGeradas: 150 });
    // ~22 páginas a 30 req/s: a leitura passa de 300 ms.
    const coletor = comReconciliacao(VARREDURA_LENTA, { reconciliacaoMaxMs: 300 });
    let c = rodarColetor(amb, coletor);
    try {
      await esperarAte(() => amb.log.linhas.some((l) => /varredura \d+ descartada: .* sem concluir/.test(l)), 30_000, "descarte");
      const e = await estadoVarredura(amb);
      assert.equal(e.varredura_etapa, null);
      assert.equal(e.ultima_reconciliacao_resumo, null, "nenhuma concluída");
      assert.deepEqual(await ausentes(amb), []);
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(amb.log.linhas.filter((l) => /varredura \d+ começando/.test(l)).length, 1, "não recomeça logo");
      // O descarte é persistido: depois de um reinício a próxima continua esperando o intervalo.
      const [d] = await amb.banco.sql<{ varredura_descartada_em: Date | null }[]>`select varredura_descartada_em from estado_coletor`;
      assert.ok(d!.varredura_descartada_em);
      await c.parar();
      const linha = amb.log.linhas.length;
      c = rodarColetor(amb, coletor);
      await esperarAte(() => amb.log.linhas.slice(linha).some((l) => /modo operando/.test(l)), 10_000, "reiniciado");
      await new Promise((r) => setTimeout(r, 1_000));
      assert.ok(!amb.log.linhas.slice(linha).some((l) => /varredura \d+ começando/.test(l)), "não recomeça depois do reinício");
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });

  it("reinício na etapa 'painel' de uma varredura completa: o resumo continua completa = true", async () => {
    const amb = await criarAmbiente({ totalGeradas: 150 });
    const coletor = comReconciliacao();
    let c = rodarColetor(amb, coletor);
    try {
      await esperarConvergencia(amb);
      const primeira = (await esperarVarredura(amb, 0)).varredura;
      await c.parar();
      // Estado de uma varredura parada logo antes da conferência com o painel.
      await amb.banco.sql`update estado_coletor set varredura_id = varredura_id + 1, varredura_iniciada_em = now(),
        varredura_etapa = 'painel', varredura_completa = true`;
      const linha = amb.log.linhas.length;
      c = rodarColetor(amb, coletor);
      const r = await esperarVarredura(amb, primeira);
      assert.equal(r.varredura, primeira + 1);
      assert.equal(r.completa, true);
      assert.ok(amb.log.linhas.slice(linha).some((l) => l.includes(`retomando a varredura ${primeira + 1} (etapa painel)`)));
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });
});
