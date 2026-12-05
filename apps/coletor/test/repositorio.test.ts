/**
 * Gravação (repositorio.ts) direto no banco, sem portal: o bruto vem da lista, `sincronizado_em` só
 * anda com mudança visível, formato inesperado mantém o valor anterior, regressão de `atualizado_em`,
 * histórico substituído por inteiro e alertas de fidelidade (só grupo S).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { hashEntregaLista } from "@rotacerta/contratos";
import { criarBancoMigrado, type BancoTeste } from "../../../packages/banco/test/apoio.ts";
import { gravarDaLista, gravarDetalhe } from "../src/repositorio.ts";
import { PULAR } from "./apoio.ts";

const OC1 = { tipo: "entrega_registrada", descricao: "Registrada", local: "Unidade Curitiba/PR", ocorrido_em: "2026-12-04T10:00:00-03:00" };
const OC2 = { tipo: "coleta_realizada", descricao: "Coletada", local: "Unidade Curitiba/PR", ocorrido_em: "2026-12-04T10:20:00-03:00" };
const OC3 = { tipo: "saida_filial", descricao: "Saiu", local: "Unidade Curitiba/PR", ocorrido_em: "2026-12-04T10:40:00-03:00" };

function item(codigo: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    codigo_rastreio: codigo,
    nota_fiscal: "NF1",
    pedido_cliente: "PED1",
    destinatario: { nome: "Fulano", cidade: "Recife", uf: "PE" },
    origem: { cidade: "Curitiba", uf: "PR" },
    peso_kg: 2.5,
    volumes: 1,
    valor_mercadoria: 100,
    valor_frete: 10,
    status: "coletada",
    previsao_entrega: "2026-12-07",
    entregue_em: null,
    criado_em: OC1.ocorrido_em,
    atualizado_em: OC2.ocorrido_em,
    ultima_ocorrencia: OC2,
    ...extra,
  };
}

const sincronizadoEm = async (b: BancoTeste, codigo: string) => {
  const [l] = await b.sql<{ sincronizado_em: Date; visto_em: Date }[]>`
    select sincronizado_em, visto_em from entregas where codigo_rastreio = ${codigo}`;
  return l!;
};
const linha = async (b: BancoTeste, codigo: string) => {
  const [l] = await b.sql<Record<string, unknown>[]>`select * from entregas where codigo_rastreio = ${codigo}`;
  return l!;
};
const pausa = () => new Promise((r) => setTimeout(r, 15));

describe("repositório", { skip: PULAR }, () => {
  let b: BancoTeste;
  before(async () => {
    b = await criarBancoMigrado();
  });
  after(() => b?.apagar());

  it("insere da lista: campos tipados, bruto, hash do contrato, histórico pendente", async () => {
    const bruto = item("RCA");
    const r = await gravarDaLista(b.sql, bruto, 7);
    assert.ok(r && r.nova && r.mudou && r.visivel && r.pendente);
    const l = await linha(b, "RCA");
    assert.equal(l.destinatario_uf, "PE");
    assert.equal(l.previsao_entrega, "2026-12-07");
    assert.equal(l.hash_lista, hashEntregaLista(bruto));
    assert.equal(l.visto_varredura, 7);
    assert.equal(l.historico_pendente, true);
  });

  it("sincronizado_em só anda com mudança visível; visto_em sempre", async () => {
    const a = await sincronizadoEm(b, "RCA");
    await pausa();
    // Releitura idêntica: nada visível muda.
    const r1 = await gravarDaLista(b.sql, item("RCA"), 8);
    assert.equal(r1!.visivel, false);
    const b1 = await sincronizadoEm(b, "RCA");
    assert.equal(b1.sincronizado_em.getTime(), a.sincronizado_em.getTime());
    assert.ok(b1.visto_em > a.visto_em);
    assert.equal((await linha(b, "RCA")).visto_varredura, 8);
    // Campo novo desconhecido e chaves em outra ordem: o hash não muda; nada visível.
    const reordenado = Object.fromEntries(Object.entries({ ...item("RCA"), prioridade: "alta" }).reverse());
    const r2 = await gravarDaLista(b.sql, reordenado, null);
    assert.equal(r2!.mudou, false);
    assert.equal((await sincronizadoEm(b, "RCA")).sincronizado_em.getTime(), a.sincronizado_em.getTime());
    assert.equal(((await linha(b, "RCA")).bruto as Record<string, unknown>).prioridade, "alta", "o bruto guarda o campo novo");
    // Mudança de status: visível.
    await pausa();
    const r3 = await gravarDaLista(b.sql, item("RCA", { status: "em_transferencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3 }), null);
    assert.equal(r3!.visivel, true);
    assert.equal(r3!.statusAntes, "coletada");
    assert.equal(r3!.statusDepois, "em_transferencia");
    assert.ok((await sincronizadoEm(b, "RCA")).sincronizado_em > a.sincronizado_em);
  });

  it("detalhe substitui o histórico; pendente some; regravar o mesmo detalhe não muda nada visível", async () => {
    const detalhe = { ...item("RCA", { status: "em_transferencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3 }), ocorrencias: [OC1, OC2, OC3] };
    const r = await gravarDetalhe(b.sql, detalhe);
    assert.equal(r.mudouHistorico, true);
    assert.deepEqual(r.alertas, []);
    const l = await linha(b, "RCA");
    assert.equal(l.historico_pendente, false);
    assert.equal((l.historico_ate as Date).toISOString(), new Date(OC3.ocorrido_em).toISOString());
    const s = await sincronizadoEm(b, "RCA");
    await pausa();
    const r2 = await gravarDetalhe(b.sql, detalhe);
    assert.equal(r2.mudouHistorico, false);
    assert.equal((await sincronizadoEm(b, "RCA")).sincronizado_em.getTime(), s.sincronizado_em.getTime());
    const oc = await b.sql`select seq, tipo from ocorrencias where codigo_rastreio = 'RCA' order by seq`;
    assert.deepEqual(oc.map((o) => o.tipo), ["entrega_registrada", "coleta_realizada", "saida_filial"]);
    // A lista com a mesma última ocorrência e o mesmo atualizado_em não reabre o pendente.
    const r3 = await gravarDaLista(b.sql, item("RCA", { status: "em_transferencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3 }), null);
    assert.equal(r3!.pendente, false);
  });

  it("formato inesperado: grava o bruto, mantém o valor tipado anterior, marca e alerta; a marca some quando volta", async () => {
    const r = await gravarDaLista(b.sql, item("RCA", { status: "em_transferencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3, valor_frete: "dez reais" }), null);
    assert.equal(r!.formatoInesperado, true);
    let l = await linha(b, "RCA");
    assert.equal(Number(l.valor_frete), 10, "manteve o anterior");
    assert.deepEqual(l.campos_invalidos, ["valor_frete"]);
    assert.equal((l.bruto as Record<string, unknown>).valor_frete, "dez reais");
    const [a] = await b.sql`select chave from alertas where resolvido_em is null and chave = 'formato:RCA'`;
    assert.ok(a);
    await gravarDaLista(b.sql, item("RCA", { status: "em_transferencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3, valor_frete: 11 }), null);
    l = await linha(b, "RCA");
    assert.equal(l.formato_inesperado, false);
    assert.deepEqual(l.campos_invalidos, []);
    const [aberto] = await b.sql`select 1 from alertas where resolvido_em is null and chave = 'formato:RCA'`;
    assert.equal(aberto, undefined, "alerta resolvido");
    // Entrega nova com formato inesperado: campos inválidos ficam nulos; atualizado_em inválido é aceito.
    const r2 = await gravarDaLista(b.sql, item("RCNOVA", { atualizado_em: "ontem", peso_kg: null }), null);
    assert.deepEqual([...r2!.formatoInesperado ? ["ok"] : []], ["ok"]);
    l = await linha(b, "RCNOVA");
    assert.equal(l.atualizado_em, null);
    assert.equal(l.peso_kg, null);
    // Sem código: não há como guardar; não lança.
    assert.equal(await gravarDaLista(b.sql, { nota_fiscal: "x" }, null), null);
  });

  it("valor estranho em formato válido (frete negativo) é gravado como veio, sem marca nem alerta", async () => {
    const r = await gravarDaLista(b.sql, item("RCNEG", { valor_frete: -5 }), null);
    assert.equal(r!.formatoInesperado, false);
    assert.equal(Number((await linha(b, "RCNEG")).valor_frete), -5);
    const [a] = await b.sql`select 1 from alertas where codigo_rastreio = 'RCNEG'`;
    assert.equal(a, undefined);
  });

  it("regressão de atualizado_em na lista: não aplica; o detalhe confirma e o portal vence, com alerta", async () => {
    const r = await gravarDaLista(b.sql, item("RCA", { status: "coletada", atualizado_em: OC2.ocorrido_em, ultima_ocorrencia: OC2 }), null);
    assert.equal(r!.regressao, true);
    assert.equal((await linha(b, "RCA")).status, "em_transferencia", "não aplicou");
    const detalhe = { ...item("RCA", { status: "coletada" }), ocorrencias: [OC1, OC2] };
    const atrasado = await gravarDetalhe(b.sql, detalhe, { codigoEsperado: "RCA" });
    assert.equal(atrasado.pendente, true);
    assert.equal((await linha(b, "RCA")).status, "em_transferencia");
    await assert.rejects(gravarDetalhe(b.sql, detalhe, { codigoEsperado: "OUTRA" }), /código de rastreio esperado/);
    await assert.rejects(gravarDetalhe(b.sql, { ...detalhe, ocorrencias: [{ ...OC1, local: 42 }] }), /histórico fora do contrato/);
    const d = await gravarDetalhe(b.sql, detalhe, { codigoEsperado: "RCA", regressaoEm: new Date(r!.atualizadoMs!) });
    assert.equal(d.regressaoConfirmada, true);
    const l = await linha(b, "RCA");
    assert.equal(l.status, "coletada");
    assert.equal((l.atualizado_em as Date).toISOString(), new Date(OC2.ocorrido_em).toISOString());
    const chaves = (await b.sql<{ chave: string }[]>`select chave from alertas where codigo_rastreio = 'RCA' and resolvido_em is null`).map((x) => x.chave);
    assert.ok(chaves.includes("regressao:RCA"));
    assert.ok(chaves.includes("historico_reescrito:RCA"), "histórico encolheu (I8)");
  });

  it("entrega vista primeiro pelo detalhe: bruto provisório; I7 e I3 violadas geram alerta", async () => {
    const d = await gravarDetalhe(b.sql, { ...item("RCDET", { ultima_ocorrencia: OC1 }), ocorrencias: [OC2, OC1] });
    assert.equal(d.provisoria, true);
    assert.ok(d.alertas.includes("historico_inicio:RCDET"));
    assert.ok(d.alertas.includes("historico_ordem:RCDET"));
    const l = await linha(b, "RCDET");
    assert.equal("ocorrencias" in (l.bruto as Record<string, unknown>), false);
  });

  it("corrige o histórico invertido sem pendência nem alerta de reescrita", async () => {
    const codigo = "RCREV";
    const resumo = item(codigo, { status: "ocorrencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3 });
    const invertido = [OC3, OC2, OC1];
    await gravarDaLista(b.sql, resumo, null);
    // Simula uma sequência armazenada com alertas já abertos e o resumo do detalhe ainda divergente.
    const anterior = await gravarDetalhe(b.sql, { ...resumo, ultima_ocorrencia: OC1, ocorrencias: invertido });
    assert.equal(anterior.pendente, true);
    assert.ok(anterior.alertas.includes(`historico_ordem:${codigo}`));

    const corrigido = await gravarDetalhe(b.sql, { ...resumo, ocorrencias: invertido });
    assert.equal(corrigido.pendente, false);
    assert.equal(corrigido.mudouHistorico, true);
    assert.deepEqual(corrigido.alertas, []);
    const eventos = await b.sql`select tipo, bruto from ocorrencias where codigo_rastreio = ${codigo} order by seq`;
    assert.deepEqual(eventos.map(({ bruto }) => bruto), [OC1, OC2, OC3]);
    const alertas = await b.sql`select tipo from alertas where codigo_rastreio = ${codigo} and resolvido_em is null`;
    assert.equal(alertas.length, 0);
    assert.equal((await gravarDaLista(b.sql, resumo, null))!.pendente, false);

    const repetido = await gravarDetalhe(b.sql, { ...resumo, ocorrencias: invertido });
    assert.equal(repetido.mudouHistorico, false);
    assert.equal(repetido.pendente, false);
  });

  it("historico_reescrito legado (aberto antes da inversão): resolvido quando a releitura confirma que era só a ordem", async () => {
    const codigo = "RCLEG";
    const resumo = item(codigo, { status: "em_transferencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3 });
    await gravarDaLista(b.sql, resumo, null);
    await gravarDetalhe(b.sql, { ...resumo, ocorrencias: [OC1, OC2, OC3] });
    // Estado deixado pela versão anterior: o portal passou a mandar o histórico invertido, e a
    // comparação "como veio" abriu historico_reescrito (sem o campo `criterio`).
    await b.sql`insert into alertas (chave, tipo, codigo_rastreio, detalhes)
      values (${`historico_reescrito:${codigo}`}, 'historico_reescrito', ${codigo}, ${b.sql.json({ antes: 3, depois: 3 })})`;
    // Releitura com o histórico ainda invertido no portal: nada mudou na cópia; o alerta é resolvido.
    const r = await gravarDetalhe(b.sql, { ...resumo, ocorrencias: [OC3, OC2, OC1] });
    assert.equal(r.mudouHistorico, false);
    assert.deepEqual(r.alertas, []);
    const abertos = await b.sql`select 1 from alertas where chave = ${`historico_reescrito:${codigo}`} and resolvido_em is null`;
    assert.equal(abertos.length, 0, "falso positivo legado resolvido");
    // Também quando a cópia ficou invertida pela versão anterior (seq 0 = a mais recente).
    await b.sql`delete from ocorrencias where codigo_rastreio = ${codigo}`;
    await b.sql`insert into ocorrencias ${b.sql([OC3, OC2, OC1].map((o, seq) => ({ codigo_rastreio: codigo, seq, tipo: o.tipo, descricao: o.descricao, local: o.local, ocorrido_em: new Date(o.ocorrido_em), bruto: b.sql.json(o) })))}`;
    await b.sql`insert into alertas (chave, tipo, codigo_rastreio, detalhes)
      values (${`historico_reescrito:${codigo}`}, 'historico_reescrito', ${codigo}, ${b.sql.json({ antes: 3, depois: 3 })})`;
    const r2 = await gravarDetalhe(b.sql, { ...resumo, ocorrencias: [OC3, OC2, OC1] });
    assert.equal(r2.mudouHistorico, true, "a ordem guardada foi corrigida");
    assert.deepEqual(r2.alertas, []);
    assert.equal((await b.sql`select 1 from alertas where chave = ${`historico_reescrito:${codigo}`} and resolvido_em is null`).length, 0);
  });

  it("historico_reescrito verdadeiro (ocorrência no meio) fica aberto nas releituras seguintes, mesmo com o histórico invertido", async () => {
    const codigo = "RCMEIO";
    const meio = { tipo: "atraso_transferencia", descricao: "Atraso", local: "Recife/PE", ocorrido_em: "2026-12-04T10:10:00-03:00" };
    const resumo = item(codigo, { status: "em_transferencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3 });
    await gravarDaLista(b.sql, resumo, null);
    await gravarDetalhe(b.sql, { ...resumo, ocorrencias: [OC1, OC2, OC3] });
    const r = await gravarDetalhe(b.sql, { ...resumo, ocorrencias: [OC3, OC2, meio, OC1] });
    assert.ok(r.alertas.includes(`historico_reescrito:${codigo}`), "I8 violada: inserção no meio");
    const eventos = await b.sql`select tipo from ocorrencias where codigo_rastreio = ${codigo} order by seq`;
    assert.deepEqual(eventos.map((e) => e.tipo), ["entrega_registrada", "atraso_transferencia", "coleta_realizada", "saida_filial"]);
    await gravarDetalhe(b.sql, { ...resumo, ocorrencias: [OC3, OC2, meio, OC1] });
    const abertos = await b.sql`select detalhes from alertas where chave = ${`historico_reescrito:${codigo}`} and resolvido_em is null`;
    assert.equal(abertos.length, 1, "o alerta verdadeiro continua aberto");
  });

  it("ausência: lista (inclusive no caminho de regressão) e detalhe 200 limpam a marca e resolvem o alerta", async () => {
    const codigo = "RCAUS";
    const marcar = async () => {
      await b.sql`update entregas set ausente_no_portal = true, ausente_desde = now() where codigo_rastreio = ${codigo}`;
      await b.sql`insert into alertas (chave, tipo, codigo_rastreio) values (${`ausente:${codigo}`}, 'ausente_no_portal', ${codigo})`;
    };
    const estado = async () => {
      const [l] = await b.sql<{ ausente_no_portal: boolean; ausente_desde: Date | null; aberto: boolean }[]>`
        select ausente_no_portal, ausente_desde,
          exists (select 1 from alertas where chave = ${`ausente:${codigo}`} and resolvido_em is null) as aberto
        from entregas where codigo_rastreio = ${codigo}`;
      return l!;
    };
    const resumo = item(codigo, { status: "em_transferencia", atualizado_em: OC3.ocorrido_em, ultima_ocorrencia: OC3 });
    await gravarDaLista(b.sql, resumo, null);
    // Lista normal.
    await marcar();
    const r1 = await gravarDaLista(b.sql, resumo, 3);
    assert.equal(r1!.reapareceu, true);
    assert.deepEqual({ ...(await estado()) }, { ausente_no_portal: false, ausente_desde: null, aberto: false });
    // Caminho de regressão da lista (atualizado_em menor que o guardado).
    await marcar();
    const r2 = await gravarDaLista(b.sql, item(codigo, { status: "coletada" }), 3);
    assert.equal(r2!.regressao, true);
    assert.equal(r2!.reapareceu, true);
    assert.deepEqual({ ...(await estado()) }, { ausente_no_portal: false, ausente_desde: null, aberto: false });
    // Detalhe 200: limpa e grava visto_em e visto_varredura.
    await marcar();
    await b.sql`update entregas set visto_em = now() - interval '1 hour', visto_varredura = 1 where codigo_rastreio = ${codigo}`;
    const d = await gravarDetalhe(b.sql, { ...resumo, ocorrencias: [OC1, OC2, OC3] }, { codigoEsperado: codigo, varreduraId: 9 });
    assert.equal(d.reapareceu, true);
    assert.deepEqual({ ...(await estado()) }, { ausente_no_portal: false, ausente_desde: null, aberto: false });
    const [v] = await b.sql<{ recente: boolean; visto_varredura: number }[]>`
      select visto_em > now() - interval '1 minute' as recente, visto_varredura from entregas where codigo_rastreio = ${codigo}`;
    assert.deepEqual({ ...v }, { recente: true, visto_varredura: 9 });
  });
});
