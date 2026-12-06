/**
 * Etapa 7: testes de cenário. Critério I11 (base = portal): depois de convergir, cada entrega do
 * portal está no banco exatamente uma vez, com os campos do contrato iguais e o histórico completo,
 * sem lacunas nem duplicatas. As falhas são injetadas DURANTE a carga sempre que faz sentido.
 *
 * O tempo dos dados do falso é manual (`controle.avancar`): mudanças acontecem quando o teste manda.
 * A retomada da fase A depois de um reinício está em `sincronizacao.test.ts`; a reconciliação (mudança
 * silenciosa, remoções, painel), em `reconciliacao*.test.ts`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { OpcoesPortalFalso } from "../../portal-falso/src/index.ts";
import {
  ausentes,
  comReconciliacao,
  criarAmbiente,
  divergencias,
  esperarAte,
  esperarConvergencia,
  esperarModo,
  esperarVarredura,
  modoAtual,
  PULAR,
  RAPIDO,
  rodarColetor,
  type Ambiente,
} from "./apoio.ts";
import type { OpcoesColetor } from "../src/coletor.ts";

/** Carga devagar o bastante para injetar falhas no meio dela: 10 por página, 30 req/s. */
const DURANTE_A_CARGA: Partial<OpcoesColetor> = {
  ...RAPIDO,
  limitador: { ritmoInicial: 30, ritmoMaximo: 30 },
  sincronizador: { ...RAPIDO.sincronizador, porPagina: 10 },
};

async function offset(amb: Ambiente): Promise<{ offset: number; concluida: boolean }> {
  const [e] = await amb.banco.sql<{ fase_a_offset: number; fase_a_concluida: boolean }[]>`
    select fase_a_offset, fase_a_concluida from estado_coletor`;
  return { offset: e!.fase_a_offset, concluida: e!.fase_a_concluida };
}

/** Espera a fase A passar de `minimo` e confirma que ela ainda não terminou. */
async function noMeioDaCarga(amb: Ambiente, minimo = 40): Promise<void> {
  await esperarAte(async () => (await offset(amb)).offset >= minimo, 20_000, `offset ≥ ${minimo}`);
  assert.equal((await offset(amb)).concluida, false, "a falha precisa entrar durante a carga");
}

/** Sobe falso + coletor, roda `cenario` e exige a convergência (I11). */
async function cenario(
  opcoesPortal: OpcoesPortalFalso,
  corpo: (amb: Ambiente) => Promise<void>,
  { coletor = DURANTE_A_CARGA, timeoutMs = 60_000 }: { coletor?: Partial<OpcoesColetor>; timeoutMs?: number } = {},
): Promise<Ambiente> {
  const amb = await criarAmbiente({ totalGeradas: 150, ...opcoesPortal });
  const c = rodarColetor(amb, coletor);
  try {
    await corpo(amb);
    await esperarConvergencia(amb, timeoutMs);
    const [{ n }] = await amb.banco.sql<{ n: number }[]>`select count(*) as n from entregas`;
    assert.ok(n >= amb.portal.controle.estado().entregas, "nenhuma entrega do portal faltando");
    return amb;
  } catch (e) {
    // Para diagnosticar: o fim do log do coletor.
    console.log(amb.log.linhas.filter((l) => !/\[detalhes\] \d/.test(l)).slice(-40).join("\n"));
    const atividade = await amb.banco.sql`
      select pid, state, wait_event_type, wait_event, left(query, 120) as query, now() - query_start as ha
      from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`.catch(() => []);
    console.log("pg_stat_activity:", JSON.stringify(atividade, null, 1));
    throw e;
  } finally {
    try { await c.parar(); } finally { await amb.fechar(); }
  }
}

describe("cenários (I11: base = portal)", { skip: PULAR }, () => {
  it("criação e atualização concorrentes durante a carga", async () => {
    await cenario({}, async (amb) => {
      await noMeioDaCarga(amb);
      amb.portal.controle.avancar(40 * 60_000); // ocorrências novas nas em andamento e entregas novas
      for (let i = 0; i < 3; i++) amb.portal.controle.criarEntrega();
    });
  });

  it("remoção acima do cursor: a autoverificação detecta o salto e faz a passada complementar; a reconciliação marca a removida", async () => {
    let removida = "";
    const amb = await criarAmbiente({ totalGeradas: 150 });
    const c = rodarColetor(amb, comReconciliacao(DURANTE_A_CARGA));
    try {
      await noMeioDaCarga(amb, 40);
      // A mais recente por criado_em: está na página 1, já lida.
      const lista = amb.portal.controle.entregas().sort((a, b) => Date.parse(b.criado_em as string) - Date.parse(a.criado_em as string));
      removida = lista[0]!.codigo_rastreio as string;
      amb.portal.controle.dados.removerEntrega({ codigo: removida });
      await esperarConvergencia(amb, 60_000, new Set([removida]));
      assert.ok(amb.log.linhas.some((l) => /passada complementar/.test(l)), "passada complementar");
      assert.ok(amb.log.linhas.some((l) => /autoverificação ok/.test(l)));
      const [{ n }] = await amb.banco.sql<{ n: number }[]>`select count(*) as n from entregas`;
      assert.equal(n, amb.portal.controle.estado().entregas + 1, "a removida continua no banco, marcada");
      // A primeira varredura depois da carga não a vê: candidata → 404 nao_encontrado → ausente (etapa 9).
      await esperarVarredura(amb, 0);
      assert.deepEqual(await ausentes(amb), [removida]);
      assert.deepEqual(await divergencias(amb), [], "I11 com a removida marcada como ausente");
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });

  // Com os grupos de empate do falso (muito maiores que os 2 pares do real), a fase A precisa de 2–3
  // passadas complementares, e em ~3% das sementes nem 3 bastam (medido: 4 passadas cobrem 58 de 60
  // sementes). Por projeto, a fase A então conclui com o alerta carga_incompleta e a RECONCILIAÇÃO
  // completa a base. Por isso o cenário roda com ela ligada (varreduras a cada 3 s): o critério é que o
  // sistema converge, não que a fase A sozinha sempre baste.
  for (const semente of [3, 5, 7]) {
    it(`empates instáveis de criado_em/atualizado_em (EMPATES=instavel, semente ${semente}): passadas complementares; a reconciliação completa o que faltar`, async () => {
      const amb = await cenario({ empates: "instavel", semente }, async () => {}, {
        coletor: comReconciliacao(DURANTE_A_CARGA, { reconciliacaoMs: 3_000 }),
      });
      assert.ok(amb.log.linhas.some((l) => /\[carga\] autoverificação: .* passada complementar/.test(l)), "os empates causaram saltos de fato");
      const incompleta = amb.log.linhas.some((l) => /\[carga\] autoverificação: ainda faltam/.test(l));
      if (incompleta) assert.ok(amb.log.linhas.some((l) => /\[reconciliacao\] .* encontrada pela varredura/.test(l)), "a varredura achou o que a fase A perdeu");
    });
  }

  it("fase A que desiste (sem passadas complementares, com empates): alerta carga_incompleta e as varreduras completam a base", async () => {
    const amb = await cenario({ empates: "instavel", semente: 3 }, async () => {}, {
      coletor: comReconciliacao(DURANTE_A_CARGA, { reconciliacaoMs: 3_000, maxComplementares: 0 }),
    });
    assert.ok(amb.log.linhas.some((l) => /\[carga\] autoverificação: ainda faltam \d+ depois de 0 passada/.test(l)), "a fase A desistiu");
    assert.ok(amb.log.linhas.some((l) => /\[reconciliacao\] .* encontrada pela varredura/.test(l)), "a varredura achou o que a fase A perdeu");
  });

  it("ocorrência retroativa dentro da margem: regressão de atualizado_em confirmada pelo detalhe; o portal vence", async () => {
    await cenario({}, async (amb) => {
      await esperarModo(amb, "operando", 30_000);
      amb.portal.controle.avancar(25 * 60_000);
      // A entrega com a ocorrência mais recente: o recuo de 1 min fica dentro da margem do incremental.
      await esperarConvergencia(amb);
      const recente = amb.portal.controle.entregas().sort((a, b) => Date.parse(b.atualizado_em as string) - Date.parse(a.atualizado_em as string))[0]!;
      amb.portal.controle.dados.ocorrenciaRetroativa({ codigo: recente.codigo_rastreio as string, retroativoMs: 60_000, variante: "i4" });
      await esperarAte(() => amb.log.linhas.some((l) => /regressão de atualizado_em confirmada/.test(l)), 15_000, "regressão confirmada");
    });
  });

  it("ocorrência retroativa com atualizado_em = agora (quebra a I4): o incremental vê", async () => {
    await cenario({}, async (amb) => {
      await noMeioDaCarga(amb);
      amb.portal.controle.dados.ocorrenciaRetroativa({ variante: "agora" });
    });
  });

  it("ocorrência futura: a marca fica limitada ao relógio do portal e o incremental continua vendo o resto", async () => {
    await cenario({}, async (amb) => {
      await noMeioDaCarga(amb);
      amb.portal.controle.dados.ocorrenciaFutura({ futuroMs: 86_400_000, variante: "i4" });
      await esperarAte(() => amb.log.linhas.some((l) => /marca limitada ao relógio do portal/.test(l)), 20_000, "marca limitada");
      // Depois da data futura, mudanças normais ainda são vistas (a marca não saltou para o futuro).
      await esperarConvergencia(amb);
      amb.portal.controle.avancar(30 * 60_000);
      amb.portal.controle.criarEntrega();
      const [e] = await amb.banco.sql<{ marca_incremental: Date }[]>`select marca_incremental from estado_coletor`;
      assert.ok(e!.marca_incremental.getTime() < Date.parse(amb.portal.controle.estado().agoraSimulada) + 1_000, "marca ≤ relógio do portal");
    });
  });

  it("atraso de visibilidade menor que a margem: a ocorrência aparece com data passada e é vista", async () => {
    await cenario({}, async (amb) => {
      await esperarModo(amb, "operando", 30_000);
      amb.portal.controle.dados.atrasoVisibilidade({ atrasoMs: 90_000 });
      amb.portal.controle.avancar(120_000); // aparece com atualizado_em 2 min no passado
    });
  });

  it("429 no meio da carga (com Retry-After)", async () => {
    await cenario({ retryAfter: true }, async (amb) => {
      await noMeioDaCarga(amb);
      amb.portal.controle.falhas.ativar("erro_429", { alvo: "v2", requisicoes: 3 });
      await esperarAte(() => amb.log.linhas.some((l) => /429 em (lista|detalhe): aguardando/.test(l)), 10_000, "429 visto");
    });
  });

  it("503 de manutenção (HTML) por alguns segundos no meio da carga", async () => {
    await cenario({}, async (amb) => {
      await noMeioDaCarga(amb);
      amb.portal.controle.falhas.ativar("manutencao_503", { duracaoMs: 2_500 });
      await esperarAte(() => amb.log.linhas.some((l) => /503 em HTML/.test(l)), 10_000, "503 visto");
    });
  });

  it("500 intermitente durante a carga", async () => {
    await cenario({}, async (amb) => {
      await noMeioDaCarga(amb);
      amb.portal.controle.falhas.ativar("erro_500", { alvo: "v2", probabilidade: 0.3, duracaoMs: 3_000 });
    });
  });

  it("JSON truncado (corpo cortado e conexão derrubada) na lista e no detalhe", async () => {
    await cenario({}, async (amb) => {
      await noMeioDaCarga(amb);
      amb.portal.controle.falhas.ativar("json_truncado", { alvo: ["lista", "detalhe"], requisicoes: 6 });
      await esperarAte(() => amb.portal.controle.falhas.estado().length === 0, 10_000, "falha consumida");
      amb.portal.controle.falhas.ativar("json_truncado", { alvo: "detalhe", requisicoes: 3, modo: "conexao" });
    });
  });

  it("campo novo no portal: guardado no bruto, o hash não muda e nada é rebuscado", async () => {
    const amb = await criarAmbiente({ totalGeradas: 150 });
    const c = rodarColetor(amb, RAPIDO);
    try {
      await esperarConvergencia(amb);
      const [antes] = await amb.banco.sql<{ s: Date }[]>`select max(sincronizado_em) as s from entregas`;
      amb.portal.controle.falhas.ativar("campo_novo", { nome: "prioridade" });
      amb.portal.controle.avancar(0);
      const detalhes = amb.requisicoes("detalhe");
      // Força a releitura: a marca volta 1 h (as entregas dessa janela voltam no incremental).
      await amb.banco.sql`update estado_coletor set marca_incremental = marca_incremental - interval '1 hour'`;
      const listas = amb.requisicoes("lista");
      await esperarAte(() => amb.requisicoes("lista") >= listas + 4, 10_000, "ciclos do incremental");
      await esperarAte(async () => {
        const [l] = await amb.banco.sql<{ n: number }[]>`select count(*) as n from entregas where bruto ? 'prioridade'`;
        return l!.n > 0;
      }, 10_000, "campo novo no bruto");
      assert.equal(amb.requisicoes("detalhe"), detalhes, "nenhum detalhe rebuscado");
      const [depois] = await amb.banco.sql<{ s: Date }[]>`select max(sincronizado_em) as s from entregas`;
      assert.equal(depois!.s.getTime(), antes!.s.getTime(), "nada visível mudou");
      assert.deepEqual(await divergencias(amb), []);
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });

  it("sessão derrubada pelo portal no meio da carga", async () => {
    await cenario({}, async (amb) => {
      await noMeioDaCarga(amb);
      amb.portal.controle.sessoes.invalidarTodas();
      await esperarAte(() => amb.log.linhas.filter((linha) => /\[sessao\] login ok/.test(linha)).length >= 2, 10_000, "novo login bem-sucedido");
    });
  });

  it("conta em espera no meio da carga e retomada", async () => {
    await cenario(
      {},
      async (amb) => {
        await noMeioDaCarga(amb);
        amb.portal.controle.conta.definir({ liberado: false });
        await esperarModo(amb, "espera", 10_000);
        const { offset: parado } = await offset(amb);
        await new Promise((r) => setTimeout(r, 500));
        assert.equal((await offset(amb)).offset, parado, "a carga parou na espera");
        amb.portal.controle.conta.definir({ liberado: true });
        await esperarAte(async () => ["carga", "operando"].includes((await modoAtual(amb)).modo), 10_000, "retomada");
      },
      { coletor: { ...DURANTE_A_CARGA, intervalos: { cicloMs: 100, contaMs: 200, esperaMs: 200, lockMs: 100, erroBaseMs: 50, erroTetoMs: 200 } } },
    );
  });
});
