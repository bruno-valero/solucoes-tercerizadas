/**
 * Mutação "atraso de visibilidade": a ocorrência acontece (ocorrido_em e atualizado_em = o instante
 * da mutação, pela I4), mas só aparece na lista, no detalhe e no painel N segundos depois. Quando
 * aparece, o atualizado_em já ficou para trás da marca de um incremental que seguiu em frente.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ehFinal, subir, violacoes } from "../apoio/ajuda.ts";

const LISTA = "/api/_/v2/entregas";
const SEG = 1000;

describe("atraso_visibilidade", async () => {
  const c = await subir({ totalGeradas: 150 });
  const ctl = c.portal.controle;
  const { token } = await c.entrar();
  const detalhe = async (codigo: string) => (await c.get(`${LISTA}/${codigo}`, token)).corpo;
  const total = async (consulta: string) => (await c.get(`${LISTA}?${consulta}`, token)).corpo.total;
  const emAndamento = () => (ctl.entregas() as any[]).find((e) => !ehFinal(e.status));

  it("a mudança só aparece N segundos depois do ocorrido_em, com atualizado_em = ocorrido_em", async () => {
    const alvo = emAndamento();
    const instante = ctl.estado().agoraSimulada;
    const m = ctl.dados.atrasoVisibilidade({ codigo: alvo.codigo_rastreio, atrasoMs: 45 * SEG });
    assert.equal(m.acao, "atraso_visibilidade");
    assert.equal((m.detalhe as any).ocorrido_em, instante);

    assert.deepEqual(await detalhe(alvo.codigo_rastreio), alvo, "agora a entrega ainda é a de antes");
    ctl.avancar(44 * SEG);
    assert.deepEqual(await detalhe(alvo.codigo_rastreio), alvo, "44 s depois, ainda escondida");
    ctl.avancar(1 * SEG);
    const depois = await detalhe(alvo.codigo_rastreio);
    assert.equal(depois.ocorrencias.length, alvo.ocorrencias.length + 1, "45 s depois, apareceu");
    assert.equal(depois.ocorrencias.at(-1).ocorrido_em, instante, "com o ocorrido_em de quando aconteceu");
    assert.equal(depois.atualizado_em, instante, "I4: atualizado_em = ocorrido_em");
    assert.deepEqual(violacoes(depois), []);
    assert.equal(ctl.estado().mudancas.length, 1);
    ctl.dados.desfazerTodas();
  });

  it("o incremental que seguiu em frente perde a mudança, a menos que a margem cubra o atraso", async () => {
    const alvo = emAndamento();
    const t0 = Date.parse(ctl.estado().agoraSimulada);
    ctl.dados.atrasoVisibilidade({ codigo: alvo.codigo_rastreio, atrasoMs: 30 * SEG });
    ctl.avancar(20 * SEG);
    // Um coletor lê agora, não vê nada de novo e avança a marca para o seu "agora".
    const marca = new Date(Date.parse(ctl.estado().agoraSimulada)).toISOString().replace(".000Z", "Z");
    assert.equal(await total(`busca=${alvo.codigo_rastreio}&atualizado_desde=${encodeURIComponent(marca)}`), 0);
    ctl.avancar(15 * SEG); // 35 s depois da mutação: a ocorrência já aparece
    const visivel = await detalhe(alvo.codigo_rastreio);
    assert.equal(Date.parse(visivel.atualizado_em), t0);
    assert.equal(await total(`busca=${alvo.codigo_rastreio}&atualizado_desde=${encodeURIComponent(marca)}`), 0, "abaixo da marca: o incremental não a vê");
    const comMargem = new Date(Date.parse(marca) - 60 * SEG).toISOString().replace(".000Z", "Z");
    assert.equal(await total(`busca=${alvo.codigo_rastreio}&atualizado_desde=${encodeURIComponent(comMargem)}`), 1, "com margem de 60 s a vê");
    ctl.dados.desfazerTodas();
  });

  it("a entrega escondida não anda sozinha antes de a ocorrência aparecer", async () => {
    const alvo = emAndamento();
    ctl.dados.atrasoVisibilidade({ codigo: alvo.codigo_rastreio, atrasoMs: 5 * 60_000 });
    ctl.avancar(4 * 60_000);
    assert.deepEqual(await detalhe(alvo.codigo_rastreio), alvo);
    ctl.avancar(2 * 60_000);
    const depois = await detalhe(alvo.codigo_rastreio);
    assert.ok(depois.ocorrencias.length > alvo.ocorrencias.length);
    for (let i = 1; i < depois.ocorrencias.length; i++) {
      assert.ok(Date.parse(depois.ocorrencias[i].ocorrido_em) >= Date.parse(depois.ocorrencias[i - 1].ocorrido_em), "ordem cronológica preservada");
    }
    ctl.dados.desfazerTodas();
  });

  it("desfazer antes de aparecer cancela a ocorrência pendente", async () => {
    const alvo = emAndamento();
    const m = ctl.dados.atrasoVisibilidade({ codigo: alvo.codigo_rastreio, atrasoMs: 30 * SEG });
    ctl.dados.desfazer(m.id);
    ctl.avancar(60 * SEG);
    const depois = await detalhe(alvo.codigo_rastreio);
    assert.equal(depois.ocorrencias.length, alvo.ocorrencias.length, "nada apareceu");
    assert.equal(ctl.estado().mudancas.length, 0);
  });

  it("atrasoMs=0 aparece na hora; o padrão vem da opção atrasoVisibilidadeMs; valor negativo é recusado", async () => {
    const alvo = emAndamento();
    ctl.dados.atrasoVisibilidade({ codigo: alvo.codigo_rastreio, atrasoMs: 0 });
    assert.equal((await detalhe(alvo.codigo_rastreio)).ocorrencias.length, alvo.ocorrencias.length + 1);
    assert.throws(() => ctl.dados.atrasoVisibilidade({ atrasoMs: -1 }), /atrasoMs/);

    const x = await subir({ totalGeradas: 60, atrasoVisibilidadeMs: 10 * SEG });
    const e = (x.portal.controle.entregas() as any[]).find((v) => !ehFinal(v.status));
    const m = x.portal.controle.dados.atrasoVisibilidade({ codigo: e.codigo_rastreio });
    assert.equal((m.detalhe as any).atrasoMs, 10 * SEG);
  });

  it("por HTTP: /_controle/dados/atraso_visibilidade", async () => {
    const r = await c.pedir("POST", "/_controle/dados/atraso_visibilidade", { cliente: null, corpo: { atrasoMs: 20_000 } });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.acao, "atraso_visibilidade");
    const ruim = await c.pedir("POST", "/_controle/dados/atraso_visibilidade", { cliente: null, corpo: { atrasoMs: -5 } });
    assert.equal(ruim.status, 400);
    ctl.dados.desfazerTodas();
  });
});
