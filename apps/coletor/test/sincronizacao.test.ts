/**
 * Sincronização (6b) contra o portal falso: carga inicial completa (I11), fila de detalhes,
 * retomada da fase A depois de um reinício, incremental e prioridade do pedido da interface.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Fila } from "../src/fila.ts";
import {
  criarAmbiente,
  divergencias,
  esperarAte,
  esperarConvergencia,
  esperarModo,
  PULAR,
  RAPIDO,
  rodarColetor,
} from "./apoio.ts";

describe("fila de detalhes", { skip: PULAR }, () => {
  it("dedupe, LEAST, versão, reabertura de esgotada e conclusão só com a versão vista", async () => {
    const amb = await criarAmbiente();
    try {
      const sql = amb.banco.sql;
      await sql`insert into entregas (codigo_rastreio, bruto, hash_lista, atualizado_em) values ('RC1', '{}', 'h', now())`;
      const f = new Fila(sql, { maxTentativas: 2, backoffBaseMs: 1, backoffTetoMs: 1 });
      await f.enfileirar([{ codigo: "RC1", prioridade: 3, ordem: 5, motivo: "carga" }, { codigo: "RC1", prioridade: 2, motivo: "carga" }]);
      let [l] = await sql`select prioridade, versao from fila_detalhes`;
      assert.deepEqual({ ...l }, { prioridade: 2, versao: 1 }, "códigos repetidos no mesmo lote: fica o mais urgente");
      await f.enfileirar([{ codigo: "RC1", prioridade: 3, motivo: "carga" }]);
      [l] = await sql`select prioridade, versao from fila_detalhes`;
      assert.deepEqual({ ...l }, { prioridade: 2, versao: 2 }, "não rebaixa; incrementa a versão");
      // Mesma prioridade com ordem menor: adianta dentro da prioridade (candidata a ausente antes das releituras).
      await f.enfileirar([{ codigo: "RC1", prioridade: 2, ordem: -5, motivo: "ausencia" }]);
      [l] = await sql`select ordem from fila_detalhes`;
      assert.equal(l!.ordem, -5);
      await f.enfileirar([{ codigo: "RC1", prioridade: 2, ordem: 3, motivo: "carga" }]);
      [l] = await sql`select ordem from fila_detalhes`;
      assert.equal(l!.ordem, -5, "ordem maior na mesma prioridade não atrasa");
      await f.enfileirar([{ codigo: "RC1", prioridade: 1, motivo: "incremental" }]);
      const item = (await f.proximo(0, 4))!;
      assert.equal(item.prioridade, 1);
      // Pedido novo durante a busca: a tentativa anterior não altera a versão atual.
      await f.enfileirar([{ codigo: "RC1", prioridade: 1, motivo: "incremental" }]);
      await f.concluir(item);
      await f.falhar(item, "resposta de um pedido antigo");
      await f.adiar(item, 10_000);
      assert.equal((await f.contar()).pendentes, 1);
      // Falhas até esgotar; um pedido novo reabre.
      const i2 = (await f.proximo(0, 4))!;
      assert.equal(i2.tentativas, 0);
      assert.equal(await f.falhar(i2, "x"), false);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(await f.falhar((await f.proximo(0, 4))!, "y"), true);
      assert.deepEqual(await f.contar(), { pendentes: 0, esgotadas: 1 });
      await f.enfileirar([{ codigo: "RC1", prioridade: 1, motivo: "incremental" }]);
      const [r] = await sql`select estado, tentativas from fila_detalhes`;
      assert.deepEqual({ ...r }, { estado: "pendente", tentativas: 0 });
    } finally {
      await amb.fechar();
    }
  });
});

describe("sincronização contra o portal falso", { skip: PULAR }, () => {
  it("avança a lista mesmo quando a resposta do incremental demora mais que seu intervalo", async () => {
    const amb = await criarAmbiente({ totalGeradas: 150 });
    const c = rodarColetor(amb, {
      ...RAPIDO,
      limitador: { ritmoInicial: 30, ritmoMaximo: 30 },
      sincronizador: { ...RAPIDO.sincronizador, porPagina: 10, incrementalMs: [250, 250] },
    });
    const progresso = async () => {
      const [linha] = await amb.banco.sql<{ offset: number; ciclo: Date | null }[]>`
        select fase_a_offset as offset, ultimo_ciclo_em as ciclo from estado_coletor`;
      return linha!;
    };
    try {
      await esperarAte(async () => (await progresso()).offset >= 20);
      const inicio = Date.now();
      amb.portal.controle.falhas.ativar("latencia", { alvo: "lista", ms: 450 });
      await esperarAte(async () => ((await progresso()).ciclo?.getTime() ?? 0) >= inicio + 500);
      const { offset } = await progresso();
      assert.ok(offset < 150, "a carga ainda está em curso");
      await esperarAte(async () => (await progresso()).offset > offset, 5_000, "avanço da fase A durante a latência");
    } finally {
      try {
        await c.parar();
      } finally {
        await amb.fechar();
      }
    }
  });

  it("carga inicial: modo carga → operando, autoverificação, todos os históricos; base = portal (I11)", async () => {
    const amb = await criarAmbiente({ totalGeradas: 300 });
    const c = rodarColetor(amb, RAPIDO);
    try {
      await esperarModo(amb, "carga");
      await esperarConvergencia(amb);
      assert.equal((await amb.banco.sql`select modo from estado_coletor`)[0]!.modo, "operando");
      const n = amb.portal.controle.estado().entregas;
      const [{ total }] = await amb.banco.sql<{ total: number }[]>`select count(*) as total from entregas`;
      assert.equal(total, n, "cada entrega exatamente uma vez");
      const linhas = amb.log.linhas.join("\n");
      assert.match(linhas, /autoverificação ok: \d+ entregas distintas vistas ≥ total/);
      assert.match(linhas, /\[detalhes\] fila vazia: históricos em dia/);
      assert.ok(amb.requisicoes("detalhe") >= n && amb.requisicoes("detalhe") <= n + 5, "~1 detalhe por entrega");
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });

  it("reinício no meio da fase A: retoma pelo offset, sem duplicar nem reler tudo", async () => {
    const amb = await criarAmbiente({ totalGeradas: 300 });
    const lento = { ...RAPIDO, sincronizador: { ...RAPIDO.sincronizador, porPagina: 20 } };
    let c = rodarColetor(amb, lento);
    try {
      await esperarAte(async () => {
        const [e] = await amb.banco.sql<{ fase_a_offset: number }[]>`select fase_a_offset from estado_coletor`;
        return e!.fase_a_offset >= 100;
      }, 20_000, "parte da carga");
      await c.parar();
      const [antes] = await amb.banco.sql<{ fase_a_offset: number; fase_a_concluida: boolean; varredura_id: number }[]>`
        select fase_a_offset, fase_a_concluida, varredura_id from estado_coletor`;
      assert.equal(antes!.fase_a_concluida, false);
      const linhaReinicio = amb.log.linhas.length;
      c = rodarColetor(amb, lento);
      await esperarConvergencia(amb);
      const depoisDoReinicio = amb.log.linhas.slice(linhaReinicio);
      assert.ok(depoisDoReinicio.some((l) => l.includes(`retomando a carga inicial no offset ${antes!.fase_a_offset}`)));
      // A primeira página lida depois do reinício é a do offset salvo, não a 1.
      const primeira = depoisDoReinicio.map((l) => l.match(/\[carga\] página (\d+)\//)).find((m) => m);
      assert.equal(Number(primeira![1]), Math.floor(antes!.fase_a_offset / 20) + 1);
      const [depois] = await amb.banco.sql<{ varredura_id: number }[]>`select varredura_id from estado_coletor`;
      assert.equal(depois!.varredura_id, antes!.varredura_id, "mesma varredura");
      const total = amb.portal.controle.estado().entregas;
      const [{ n }] = await amb.banco.sql<{ n: number }[]>`select count(*) as n from entregas`;
      assert.equal(n, total);
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });

  it("incremental: mudanças do portal (novas entregas e ocorrências) chegam com histórico, sem reler tudo", async () => {
    const amb = await criarAmbiente({ totalGeradas: 200 });
    const c = rodarColetor(amb, RAPIDO);
    try {
      await esperarConvergencia(amb);
      const detalhesAntes = amb.requisicoes("detalhe");
      // 45 min do tempo dos dados: entregas novas e ocorrências novas nas em andamento.
      amb.portal.controle.avancar(45 * 60_000);
      const criada = amb.portal.controle.criarEntrega();
      await esperarConvergencia(amb, 30_000);
      const mudaram = amb.requisicoes("detalhe") - detalhesAntes;
      assert.ok(mudaram > 0 && mudaram < 150, `${mudaram} detalhes: só os que mudaram`);
      assert.ok(amb.log.linhas.some((l) => l.includes(`${criada.codigo_rastreio as string} nova`)), "log mostra a entrega nova");
      assert.ok(amb.log.linhas.some((l) => /\[incremental\] \d+ mudança\(s\)/.test(l)));
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });

  it("pedido da interface (prioridade 0) passa na frente da carga de históricos", async () => {
    const amb = await criarAmbiente({ totalGeradas: 300 });
    // Ritmo baixo, para a fila de históricos ainda estar cheia quando o pedido chegar.
    const c = rodarColetor(amb, { ...RAPIDO, limitador: { ritmoInicial: 25, ritmoMaximo: 25 } });
    try {
      await esperarAte(async () => {
        const [e] = await amb.banco.sql<{ fase_a_concluida: boolean }[]>`select fase_a_concluida from estado_coletor`;
        return e!.fase_a_concluida;
      }, 30_000, "lista carregada");
      const [alvo] = await amb.banco.sql<{ codigo_rastreio: string }[]>`
        select f.codigo_rastreio from fila_detalhes f order by prioridade desc, ordem desc limit 1`;
      const codigo = alvo!.codigo_rastreio;
      // Como a API grava (apps/api): prioridade 0, motivo 'interface'.
      await amb.banco.sql`update fila_detalhes set prioridade = 0, ordem = 0, motivo = 'interface', versao = versao + 1 where codigo_rastreio = ${codigo}`;
      const [{ pendentes }] = await amb.banco.sql<{ pendentes: number }[]>`select count(*) as pendentes from fila_detalhes`;
      await esperarAte(async () => {
        const [l] = await amb.banco.sql<{ historico_pendente: boolean }[]>`select historico_pendente from entregas where codigo_rastreio = ${codigo}`;
        return l!.historico_pendente === false && amb.log.linhas.some((linha) => linha.includes(`${codigo}: histórico pedido pela interface atualizado`));
      }, 5_000, "histórico pedido");
      const [{ restantes }] = await amb.banco.sql<{ restantes: number }[]>`select count(*) as restantes from fila_detalhes`;
      assert.ok(restantes > pendentes - 15, `atendido logo (${pendentes} → ${restantes} na fila)`);
      await esperarConvergencia(amb, 60_000);
      assert.deepEqual(await divergencias(amb), []);
    } finally {
      try { await c.parar(); } finally { await amb.fechar(); }
    }
  });
});
