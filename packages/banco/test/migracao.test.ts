/**
 * Integração do schema (0001_inicial.sql) com o Postgres e a conexão (conexao.ts):
 * a migração aplica do zero e é idempotente; os CHECKs recusam o que o NOSSO código escreveria de
 * incoerente e aceitam dado estranho do portal; bigint/count(*) chegam como number; date como texto.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { criarBancoVazio, encerrarBancos, PULAR, rodarMigrador, type BancoTeste } from "./apoio.ts";

const VIOLACAO_CHECK = "23514";

/** Uma entrega mínima válida (bruto e hash são do coletor; aqui só o formato importa). */
function entrega(codigo: string, extra: Record<string, unknown> = {}) {
  return {
    codigo_rastreio: codigo,
    bruto: { codigo_rastreio: codigo },
    hash_lista: "x",
    atualizado_em: new Date("2026-12-04T19:25:27-03:00"),
    ...extra,
  };
}

describe("banco: migração e schema", { skip: PULAR }, () => {
  let b: BancoTeste;
  before(async () => {
    b = await criarBancoVazio();
  });
  after(async () => {
    await b?.apagar();
    await encerrarBancos();
  });

  it("aplica num banco vazio e é idempotente", async () => {
    const primeira = await rodarMigrador(b.url);
    assert.equal(primeira.codigo, 0, primeira.saida);
    assert.match(primeira.saida, /aplicada: 0001_inicial\.sql/);

    const segunda = await rodarMigrador(b.url);
    assert.equal(segunda.codigo, 0, segunda.saida);
    assert.match(segunda.saida, /nada a aplicar \(1 já aplicadas\)/);

    const tabelas = await b.sql<{ t: string }[]>`
      select table_name as t from information_schema.tables where table_schema = 'public' order by 1`;
    assert.deepEqual(
      tabelas.map((l) => l.t),
      ["_migracoes", "alertas", "atividade_interface", "entregas", "estado_coletor", "fila_detalhes", "ocorrencias", "saude_rotas", "sessao_portal"],
    );
    // Linhas únicas semeadas uma vez só.
    const [{ n }] = await b.sql<{ n: number }[]>`select count(*) as n from estado_coletor`;
    assert.equal(n, 1);
  });

  it("CHECKs recusam o incoerente que o coletor poderia escrever", async () => {
    const casos: [string, () => Promise<unknown>][] = [
      ["ausente_no_portal sem ausente_desde", () => b.sql`insert into entregas ${b.sql(entrega("RCA1", { ausente_no_portal: true }))}`],
      ["ausente_desde sem ausente_no_portal", () => b.sql`insert into entregas ${b.sql(entrega("RCA2", { ausente_desde: new Date() }))}`],
      ["atualizado_em nulo sem formato_inesperado", () => b.sql`insert into entregas ${b.sql(entrega("RCA3", { atualizado_em: null }))}`],
      ["campos_invalidos sem formato_inesperado", () => b.sql`insert into entregas ${b.sql(entrega("RCA4", { campos_invalidos: ["peso_kg"] }))}`],
      ["tentativas < 0", () => b.sql`insert into fila_detalhes (codigo_rastreio, prioridade, motivo, tentativas) values ('RCF1', 1, 'x', -1)`],
      ["prioridade fora de 0–4", () => b.sql`insert into fila_detalhes (codigo_rastreio, prioridade, motivo) values ('RCF2', 5, 'x')`],
      ["estado da fila desconhecido", () => b.sql`insert into fila_detalhes (codigo_rastreio, prioridade, motivo, estado) values ('RCF3', 1, 'x', 'feita')`],
      ["modo desconhecido", () => b.sql`update estado_coletor set modo = 'dormindo'`],
      ["fase_a_offset < 0", () => b.sql`update estado_coletor set fase_a_offset = -1`],
      ["logins_total < 0", () => b.sql`update sessao_portal set logins_total = -1`],
      ["segunda linha de sessão", () => b.sql`insert into sessao_portal (id) values (2)`],
      ["rota de saúde desconhecida", () => b.sql`insert into saude_rotas (rota) values ('v1')`],
    ];
    for (const [nome, consulta] of casos) {
      await assert.rejects(consulta, (e: { code?: string }) => {
        assert.equal(e.code, VIOLACAO_CHECK, `${nome}: esperava violação de CHECK, veio ${e.code}`);
        return true;
      }, nome);
    }
  });

  it("aceita dado estranho do portal num formato válido (sem CHECK em dado do portal)", async () => {
    await b.sql`insert into entregas ${b.sql(
      entrega("RCESTRANHO1", { valor_frete: -12.5, peso_kg: 0, volumes: -3, status: "status_que_nao_existe", destinatario_uf: "XX" }),
    )}`;
    const [l] = await b.sql<{ valor_frete: string; status: string }[]>`
      select valor_frete, status from entregas where codigo_rastreio = 'RCESTRANHO1'`;
    assert.equal(l!.status, "status_que_nao_existe");
    assert.equal(Number(l!.valor_frete), -12.5);
    // Formato inesperado coerente: atualizado_em nulo com a marca e os campos.
    await b.sql`insert into entregas ${b.sql(entrega("RCFORMATO1", { atualizado_em: null, formato_inesperado: true, campos_invalidos: ["atualizado_em"] }))}`;
    // Ausência coerente.
    await b.sql`insert into entregas ${b.sql(entrega("RCAUSENTE1", { ausente_no_portal: true, ausente_desde: new Date() }))}`;
  });

  it("bigint e count(*) chegam como number", async () => {
    const [c] = await b.sql<{ n: unknown }[]>`select count(*) as n from entregas`;
    assert.equal(typeof c!.n, "number");
    assert.equal(c!.n, 3);
    const [e] = await b.sql<{ varredura_id: unknown }[]>`update estado_coletor set varredura_id = varredura_id + 1 returning varredura_id`;
    assert.equal(e!.varredura_id, 1);
    const [a] = await b.sql<{ id: unknown }[]>`insert into alertas (chave, tipo) values ('k', 't') returning id`;
    assert.equal(typeof a!.id, "number");
    const [v] = await b.sql<{ versao: unknown }[]>`
      insert into fila_detalhes (codigo_rastreio, prioridade, motivo) values ('RCV1', 2, 'x') returning versao`;
    assert.equal(v!.versao, 1);
  });

  it("date chega como texto (sem deslocamento de fuso) e aceita texto na escrita", async () => {
    await b.sql`update entregas set previsao_entrega = ${"2026-12-07"} where codigo_rastreio = 'RCESTRANHO1'`;
    const [l] = await b.sql<{ previsao_entrega: unknown }[]>`
      select previsao_entrega from entregas where codigo_rastreio = 'RCESTRANHO1'`;
    assert.equal(l!.previsao_entrega, "2026-12-07");
    const [d] = await b.sql<{ d: unknown }[]>`select '2026-01-01'::date as d`;
    assert.equal(d!.d, "2026-01-01");
  });
});
