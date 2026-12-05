import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PainelApi } from "@rotacerta/contratos";
import type { FastifyInstance } from "fastify";
import { criarBancoMigrado, encerrarBancos, PULAR, type BancoTeste } from "../../../packages/banco/test/apoio.ts";
import { criarApp } from "../src/app.ts";

type EntregaFixture = {
  codigo: string;
  status: string | null;
  uf: string | null;
  atualizada: string | null;
  criada?: string;
  entregue?: string;
  previsao?: string;
  historicoEmDia?: boolean;
  ausente?: boolean;
};

describe("GET /api/painel", { skip: PULAR }, () => {
  let banco: BancoTeste | undefined;
  let app: FastifyInstance | undefined;
  let hoje: string;

  const dia = (diasAtras: number) => new Date(Date.parse(hoje) - diasAtras * 86_400_000).toISOString().slice(0, 10);
  const local = (diasAtras: number, horario = "12:00") => `${dia(diasAtras)}T${horario}:00-03:00`;
  const iso = (data: string) => new Date(data).toISOString();

  before(async () => {
    banco = await criarBancoMigrado();
    app = await criarApp(banco.sql);
    const [relogio] = await banco.sql<{ hoje: string }[]>`select (now() at time zone 'America/Sao_Paulo')::date as hoje`;
    hoje = relogio!.hoje;
  });

  after(async () => {
    await app?.close();
    await banco?.apagar();
    await encerrarBancos();
  });

  async function painel(): Promise<PainelApi> {
    const r = await app!.inject({ method: "GET", url: "/api/painel" });
    assert.equal(r.statusCode, 200, r.body);
    return PainelApi.parse(r.json());
  }

  it("devolve indicadores zerados, média indisponível e 14 dias na base vazia", async () => {
    assert.deepEqual(await painel(), {
      indicadores: {
        pontualidade: { no_prazo: 0, avaliadas: 0 },
        em_transito: 0,
        atrasadas: 0,
        tempo_medio: { horas: null, avaliadas: 0, elegiveis: 0 },
      },
      por_uf: [],
      transito_sem_uf: 0,
      por_status: [],
      por_dia: Array.from({ length: 14 }, (_, i) => ({ dia: dia(13 - i), criadas: 0, despachadas: 0, entregues: 0 })),
      recentes: [],
    });
  });

  it("aplica as janelas locais, explica a cobertura e conserva os status da base", async () => {
    const sql = banco!.sql;
    const ontem = local(1);
    const anteontem = local(2);
    const amanha = local(-1);
    const entregas: EntregaFixture[] = [
      { codigo: "RC01", status: "entregue", uf: "SP", atualizada: ontem, criada: local(13, "23:00"),
        entregue: local(12, "23:00"), previsao: dia(12), historicoEmDia: true },
      { codigo: "RC02", status: "entregue", uf: "RJ", atualizada: ontem, criada: local(6),
        entregue: local(5), previsao: dia(6) },
      { codigo: "RC03", status: "entregue", uf: "SP", atualizada: anteontem, criada: local(31),
        entregue: local(29, "00:00"), historicoEmDia: true },
      { codigo: "RC04", status: "entregue", uf: "CE", atualizada: local(10), criada: local(40),
        entregue: local(30, "23:59"), previsao: dia(29) },
      { codigo: "RC05", status: "entregue", uf: "BA", atualizada: amanha, criada: local(1, "21:00"),
        entregue: amanha, previsao: dia(-1) },
      { codigo: "RC06", status: "coletada", uf: "SP", atualizada: anteontem, criada: anteontem, previsao: dia(1) },
      { codigo: "RC07", status: "em_transferencia", uf: "ZZ", atualizada: anteontem, previsao: hoje },
      { codigo: "RC08", status: "em_rota_entrega", uf: null, atualizada: local(3) },
      { codigo: "RC09", status: "ocorrencia", uf: "AC", atualizada: local(1, "23:00"), previsao: dia(1) },
      { codigo: "RC10", status: "aguardando_coleta", uf: "AC", atualizada: local(1, "23:30"), previsao: dia(1) },
      { codigo: "RC11", status: "retida_fiscalizacao", uf: "RJ", atualizada: ontem, criada: amanha, previsao: dia(1) },
      { codigo: "RC12", status: null, uf: "RJ", atualizada: null, previsao: dia(1) },
      { codigo: "RC13", status: "cancelada", uf: "RJ", atualizada: local(4), previsao: dia(1) },
      { codigo: "RC14", status: "coletada", uf: "SP", atualizada: local(0, "00:00"), criada: local(0, "00:00"),
        entregue: local(0, "00:00"), previsao: dia(1), ausente: true },
    ];
    await sql`insert into entregas ${sql(entregas.map((e) => ({
      codigo_rastreio: e.codigo,
      status: e.status,
      destinatario_uf: e.uf,
      atualizado_em: e.atualizada,
      criado_em: e.criada ?? null,
      entregue_em: e.entregue ?? null,
      previsao_entrega: e.previsao ?? null,
      bruto: sql.json({}),
      hash_lista: e.codigo,
      historico_pendente: !e.historicoEmDia,
      historico_ate: e.historicoEmDia ? e.atualizada : null,
      formato_inesperado: e.atualizada === null,
      ausente_no_portal: e.ausente ?? false,
      ausente_desde: e.ausente ? e.atualizada : null,
    })))}`;
    await sql`insert into ocorrencias (codigo_rastreio, seq, tipo, ocorrido_em, bruto) values
      ('RC01', 0, 'entrega_registrada', ${local(14)}, '{}'),
      ('RC01', 1, 'coleta_realizada', ${local(12, "10:00")}, '{}'),
      ('RC01', 2, 'coleta_realizada', ${local(13, "23:00")}, '{}'),
      ('RC01', 3, 'coleta_realizada', ${amanha}, '{}'),
      ('RC01', 4, 'coleta_realizada', null, '{}'),
      ('RC02', 0, 'coleta_realizada', ${local(6, "16:00")}, '{}'),
      ('RC03', 0, 'coleta_realizada', ${local(28)}, '{}'),
      ('RC03', 1, 'coleta_realizada', null, '{}'),
      ('RC01', 5, 'saida_filial', ${local(12, "22:30")}, '{}'),
      ('RC01', 6, 'saida_filial', ${local(11)}, '{}'),
      ('RC02', 1, 'saida_filial', ${local(6, "18:00")}, '{}'),
      ('RC03', 2, 'saida_filial', ${local(29)}, '{}'),
      ('RC03', 3, 'saida_filial', ${local(2)}, '{}'),
      ('RC05', 0, 'saida_filial', ${amanha}, '{}'),
      ('RC05', 1, 'saida_filial', null, '{}'),
      ('RC14', 0, 'saida_filial', ${local(3)}, '{}')`;

    await sql`insert into fila_detalhes (codigo_rastreio, prioridade, motivo, estado)
      values ('RC06', 1, 'incremental', 'pendente'), ('RC07', 2, 'carga', 'esgotada')`;

    const resposta = await painel();
    assert.deepEqual(resposta.indicadores, {
      pontualidade: { no_prazo: 1, avaliadas: 2 },
      em_transito: 4,
      atrasadas: 3,
      tempo_medio: { horas: 24, avaliadas: 1, elegiveis: 3 },
    });
    assert.deepEqual(resposta.por_uf, [
      { uf: "AC", em_transito: 1, ultima_mudanca_em: iso(local(1, "23:30")) },
      { uf: "BA", em_transito: 0, ultima_mudanca_em: null },
      { uf: "CE", em_transito: 0, ultima_mudanca_em: iso(local(10)) },
      { uf: "RJ", em_transito: 0, ultima_mudanca_em: iso(ontem) },
      { uf: "SP", em_transito: 1, ultima_mudanca_em: iso(ontem) },
    ]);
    assert.equal(resposta.transito_sem_uf, 2);
    assert.deepEqual(resposta.por_status, [
      { status: "entregue", total: 5 },
      { status: "aguardando_coleta", total: 1 },
      { status: "cancelada", total: 1 },
      { status: "coletada", total: 1 },
      { status: "em_rota_entrega", total: 1 },
      { status: "em_transferencia", total: 1 },
      { status: "ocorrencia", total: 1 },
      { status: "retida_fiscalizacao", total: 1 },
      { status: null, total: 1 },
    ]);
    assert.deepEqual(resposta.por_dia.filter(({ criadas, despachadas, entregues }) => criadas || despachadas || entregues), [
      { dia: dia(13), criadas: 1, despachadas: 0, entregues: 0 },
      { dia: dia(12), criadas: 0, despachadas: 1, entregues: 1 },
      { dia: dia(6), criadas: 1, despachadas: 1, entregues: 0 },
      { dia: dia(5), criadas: 0, despachadas: 0, entregues: 1 },
      { dia: dia(2), criadas: 1, despachadas: 0, entregues: 0 },
      { dia: dia(1), criadas: 1, despachadas: 0, entregues: 0 },
    ]);
    assert.deepEqual(resposta.recentes.map((e) => e.codigo_rastreio), ["RC10", "RC09", "RC01", "RC02", "RC11", "RC03", "RC06", "RC07"]);
    assert.equal(resposta.recentes.find((e) => e.codigo_rastreio === "RC01")?.previsao_entrega, dia(12));
    assert.equal(resposta.recentes.find((e) => e.codigo_rastreio === "RC03")?.previsao_entrega, null);
    assert.equal(resposta.recentes.find((e) => e.codigo_rastreio === "RC01")?.historico_pendente, false);
    assert.equal(resposta.recentes.find((e) => e.codigo_rastreio === "RC01")?.estado_fila_historico, null);
    assert.equal(resposta.recentes.find((e) => e.codigo_rastreio === "RC06")?.estado_fila_historico, "pendente");
    assert.equal(resposta.recentes.find((e) => e.codigo_rastreio === "RC07")?.estado_fila_historico, "esgotada");
    const [gravada] = await sql<{ sincronizado_em: Date }[]>`select sincronizado_em from entregas where codigo_rastreio = 'RC06'`;
    assert.equal(resposta.recentes.find((e) => e.codigo_rastreio === "RC06")?.sincronizado_em, gravada?.sincronizado_em.toISOString());
  });
});
