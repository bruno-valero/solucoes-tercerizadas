/**
 * Correções da revisão geral de 06/12 (jornada 34), contra o portal falso:
 * - dado que o banco recusa (caractere nulo) não trava a fila: na lista e no detalhe, vira falha
 *   daquela entrega, com alerta `gravacao_recusada`, e o resto segue;
 * - detalhe que dá 500 sempre numa entrega só passa a contar tentativa, MAS só quando outros
 *   detalhes respondem: com a rota de detalhe inteira fora (lista respondendo), nada conta e a
 *   recuperação é imediata quando ela volta (condição do candidato: o portal estará instável);
 * - a varredura reabre itens esgotados há mais de 15 min;
 * - `Retry-After` num 503 é respeitado.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enfileirar } from "../src/fila.ts";
import {
  alertaAberto,
  ausentes,
  comReconciliacao,
  criarAmbiente,
  esperarAte,
  esperarConvergencia,
  esperarVarredura,
  FINAIS,
  PULAR,
  RAPIDO,
  rodarColetor,
  servidorStub,
  type Ambiente,
} from "./apoio.ts";

const NULO = "\u0000";

function naoFinais(amb: Ambiente): string[] {
  return amb.portal.controle
    .entregas()
    .filter((e) => !FINAIS.includes(e.status as string))
    .map((e) => e.codigo_rastreio as string);
}

async function statusGravado(amb: Ambiente, codigo: string): Promise<string | null> {
  const [l] = await amb.banco.sql<{ status: string | null }[]>`select status from entregas where codigo_rastreio = ${codigo}`;
  return l?.status ?? null;
}

async function itemFila(amb: Ambiente, codigo: string) {
  const [l] = await amb.banco.sql<{ estado: string; tentativas: number; ultimo_erro: string | null }[]>`
    select estado, tentativas, ultimo_erro from fila_detalhes where codigo_rastreio = ${codigo}`;
  return l;
}

/** Mudanças em outras entregas, uma por segundo, para manter detalhes respondendo. */
function trafego(amb: Ambiente, codigos: string[]): () => void {
  let i = 0;
  const t = setInterval(() => {
    const codigo = codigos[i++ % codigos.length]!;
    try {
      amb.portal.controle.dados.statusNovo({ codigo });
    } catch {
      /* a entrega pode ter virado final: segue com a próxima */
    }
  }, 1_000);
  return () => clearInterval(t);
}

describe("revisão geral: dado recusado pelo banco", { skip: PULAR }, () => {
  it("caractere nulo na lista: a entrega é ignorada com alerta e as outras continuam sincronizando", async () => {
    const amb = await criarAmbiente({ totalGeradas: 40 });
    const c = rodarColetor(amb, RAPIDO);
    try {
      await esperarConvergencia(amb, 60_000);
      const [a, b] = naoFinais(amb);
      const nulo = amb.portal.controle.dados.statusNovo({ codigo: a!, descricao: `linha${NULO}quebrada` });
      await esperarAte(() => alertaAberto(amb, `gravacao_lista:${a}`), 15_000, "alerta da lista");
      const m = amb.portal.controle.dados.statusNovo({ codigo: b! });
      await esperarAte(async () => (await statusGravado(amb, b!)) === amb.portal.controle.entrega(b!)!.status, 15_000, "outra entrega sincronizada");
      assert.ok(m, "mudança aplicada");
      assert.ok(amb.log.linhas.some((l) => l.includes(`${a}: ignorado, o banco recusou o dado`)), "log da recusa");
      // O portal corrige o dado: a gravação seguinte resolve o alerta.
      amb.portal.controle.dados.desfazer(nulo.id);
      await esperarAte(async () => !(await alertaAberto(amb, `gravacao_lista:${a}`)), 15_000, "alerta resolvido");
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });

  it("caractere nulo só no histórico: falha do item com alerta, sem travar a fila", async () => {
    const amb = await criarAmbiente({ totalGeradas: 40 });
    const c = rodarColetor(amb, RAPIDO);
    try {
      await esperarConvergencia(amb, 60_000);
      const [a, b] = naoFinais(amb);
      // Inserida no meio: a lista não muda, só o detalhe (que a interface pede).
      amb.portal.controle.dados.ocorrenciaNoMeio({ codigo: a!, tipo: `tipo${NULO}nulo` });
      await enfileirar(amb.banco.sql, [{ codigo: a!, prioridade: 0, motivo: "interface" }]);
      await esperarAte(() => alertaAberto(amb, `gravacao_detalhe:${a}`), 15_000, "alerta do detalhe");
      const item = await itemFila(amb, a!);
      assert.ok(item && item.tentativas >= 1, `o item contou tentativa (${JSON.stringify(item)})`);
      amb.portal.controle.dados.statusNovo({ codigo: b! });
      await esperarAte(async () => (await statusGravado(amb, b!)) === amb.portal.controle.entrega(b!)!.status, 15_000, "a fila andou");
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });
});

describe("revisão geral: detalhe que falha sempre", { skip: PULAR }, () => {
  it("500 só numa entrega, com outros detalhes respondendo: conta tentativa da entrega", async () => {
    const amb = await criarAmbiente({ totalGeradas: 40 });
    const c = rodarColetor(amb, RAPIDO);
    let parar = () => {};
    try {
      await esperarConvergencia(amb, 60_000);
      const [alvo, ...outras] = naoFinais(amb);
      amb.portal.controle.falhas.ativar("erro_500", { alvo: "detalhe", codigo: alvo!, probabilidade: 1 });
      await enfileirar(amb.banco.sql, [{ codigo: alvo!, prioridade: 1, motivo: "incremental" }]);
      parar = trafego(amb, outras);
      await esperarAte(() => amb.log.linhas.some((l) => l.includes(`${alvo}: o detalhe falhou`)), 40_000, "falha contada como da entrega");
      const item = await itemFila(amb, alvo!);
      assert.ok(item && item.tentativas >= 1, `tentativa contada (${JSON.stringify(item)})`);
      assert.match(item!.ultimo_erro ?? "", /só nesta entrega/);
    } finally {
      parar();
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });

  it("rota de detalhe inteira fora com a lista respondendo: nada conta nem esgota, e tudo volta quando ela volta", async () => {
    const amb = await criarAmbiente({ totalGeradas: 40 });
    const c = rodarColetor(amb, RAPIDO);
    let parar = () => {};
    try {
      await esperarConvergencia(amb, 60_000);
      amb.portal.controle.falhas.ativar("erro_500", { alvo: "detalhe", probabilidade: 1 });
      parar = trafego(amb, naoFinais(amb));
      await new Promise((ok) => setTimeout(ok, 15_000));
      parar();
      assert.ok(!amb.log.linhas.some((l) => l.includes("conta como falha da entrega")), "nenhuma falha atribuída a uma entrega");
      const [{ n }] = await amb.banco.sql<{ n: number }[]>`select count(*)::int as n from fila_detalhes where tentativas > 0 or estado = 'esgotada'`;
      assert.equal(n, 0, "nenhum item contou tentativa nem esgotou");
      const [{ p }] = await amb.banco.sql<{ p: number }[]>`select count(*)::int as p from fila_detalhes where estado = 'pendente'`;
      assert.ok(p > 0, "havia históricos esperando a rota voltar");
      amb.portal.controle.falhas.desligar("erro_500");
      await esperarConvergencia(amb, 60_000);
    } finally {
      parar();
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });
});

describe("revisão geral: esgotados voltam na varredura", { skip: PULAR }, () => {
  it("um item esgotado há mais de 15 min volta à fila com uma tentativa e é lido", async () => {
    const amb = await criarAmbiente({ totalGeradas: 40 });
    const c = rodarColetor(amb, comReconciliacao(RAPIDO, { reconciliacaoMs: 2_000 }));
    try {
      await esperarConvergencia(amb, 60_000);
      await esperarVarredura(amb, 0);
      const [alvo, recente] = naoFinais(amb);
      const esgotar = (codigo: string, ha: string) => amb.banco.sql`
        insert into fila_detalhes (codigo_rastreio, prioridade, motivo, estado, tentativas, proxima_tentativa_em, ultimo_erro)
        values (${codigo}, 2, 'carga', 'esgotada', 6, now() - ${ha}::interval, 'teste')
        on conflict (codigo_rastreio) do update set estado = 'esgotada', tentativas = 6,
          proxima_tentativa_em = now() - ${ha}::interval, ultimo_erro = 'teste'`;
      await esgotar(recente!, "1 minute");
      await esgotar(alvo!, "20 minutes");
      // A próxima varredura que começar depois do insert devolve o antigo (sem depender de qual).
      await esperarAte(() => amb.log.linhas.some((l) => l.includes("de volta à fila") && l.includes(alvo!)), 30_000, "log da reabertura");
      await esperarAte(async () => (await itemFila(amb, alvo!)) === undefined, 15_000, "item lido e concluído");
      assert.equal((await itemFila(amb, recente!))?.estado, "esgotada", "esgotado há 1 min não volta");
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });
});

describe("revisão geral: 404 fora de uma varredura", { skip: PULAR }, () => {
  it("antecipa a próxima varredura, que confirma a ausência; o mesmo código não antecipa de novo", async () => {
    const amb = await criarAmbiente({ totalGeradas: 40 });
    const c = rodarColetor(amb, comReconciliacao(RAPIDO));
    try {
      await esperarConvergencia(amb, 60_000);
      const primeira = await esperarVarredura(amb, 0);
      // A última varredura "terminou há 10 min" (o intervalo normal, 10 min no teste, não venceu).
      await amb.banco.sql`update estado_coletor set ultima_reconciliacao_em = now() - interval '10 minutes', varredura_descartada_em = null where id = 1`;
      const [alvo] = naoFinais(amb);
      amb.portal.controle.dados.removerEntrega({ codigo: alvo! });
      await enfileirar(amb.banco.sql, [{ codigo: alvo!, prioridade: 0, motivo: "interface" }]);
      await esperarAte(() => amb.log.linhas.some((l) => l.includes(`${alvo}: 404`) && l.includes("antecipada")), 15_000, "varredura antecipada");
      await esperarVarredura(amb, primeira.varredura, 60_000);
      await esperarAte(async () => (await ausentes(amb)).includes(alvo!), 30_000, "ausência confirmada pela varredura");
      // Outro 404 do mesmo código logo depois: não antecipa de novo.
      await amb.banco.sql`update estado_coletor set ultima_reconciliacao_em = now() - interval '10 minutes' where id = 1`;
      const antes = amb.log.linhas.filter((l) => l.includes("antecipada")).length;
      await enfileirar(amb.banco.sql, [{ codigo: alvo!, prioridade: 0, motivo: "interface" }]);
      await esperarAte(async () => (await itemFila(amb, alvo!)) === undefined, 15_000, "segundo pedido concluído");
      assert.equal(amb.log.linhas.filter((l) => l.includes("antecipada")).length, antes, "o mesmo código não antecipa duas vezes na hora");
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });
});

describe("revisão geral: Retry-After num 503", { skip: PULAR }, () => {
  it("o coletor espera o que o portal pediu antes de tentar de novo", async () => {
    const amb = await criarAmbiente();
    const chegadas: number[] = [];
    const stub = await servidorStub(() => {
      chegadas.push(Date.now());
      return chegadas.length === 1
        ? { status: 503, corpo: { erro: "servico_indisponivel" }, cabecalhos: { "Retry-After": "2" } }
        : { status: 200, corpo: {} };
    });
    try {
      const p = amb.montar({ baseUrl: stub.url });
      const pedir = () => p.cliente.requisitar({ rota: "lista", metodo: "GET", caminho: "/v2/entregas" });
      // Duas ao mesmo tempo: a segunda também espera (a pausa é global, não só da que levou o 503).
      await Promise.all([pedir(), pedir()]);
      assert.equal(chegadas.length, 3);
      assert.ok(chegadas[1]! - chegadas[0]! >= 1_950, `a outra requisição esperou a pausa (${chegadas[1]! - chegadas[0]!} ms)`);
      assert.ok(chegadas[2]! - chegadas[0]! >= 1_950, `a retentativa esperou o Retry-After (${chegadas[2]! - chegadas[0]!} ms)`);
      assert.ok(amb.log.linhas.some((l) => l.includes("(Retry-After)")), "log diz de onde veio a espera");
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });
});
