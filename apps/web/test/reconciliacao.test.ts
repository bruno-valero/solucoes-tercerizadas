/** Regra de exibição da reconciliação (domínio, sem React): fase do pedido, botão, textos e progresso. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEMORA_DO_PEDIDO_MS,
  TEXTO_DO_PEDIDO_ENVIADO,
  faseDoPedido,
  formatarDuracao,
  visaoDaReconciliacao,
  type ContextoDaReconciliacao,
  type EstadoDaReconciliacao,
} from "../src/dominio/reconciliacao.ts";

const T0 = Date.parse("2026-12-05T15:00:00.000Z");
const iso = (deslocamentoMs: number) => new Date(T0 + deslocamentoMs).toISOString();

const REPOUSO: EstadoDaReconciliacao = {
  em_andamento: false, etapa: null, varredura_offset: 2015, total_inicial: 2015, percentual: null,
  varredura_iniciada_em: iso(-3_600_000), ultima_em: iso(-1_800_000), pedido_em: null, pedido_pendente: false,
  resumo: { entregas: 2016, divergencias: 3, candidatas: 2, ausentes_marcadas: 1, painel_confere: true, duracao_s: 42 },
};
const SEM_VARREDURA: EstadoDaReconciliacao = {
  em_andamento: false, etapa: null, varredura_offset: null, total_inicial: null, percentual: null,
  varredura_iniciada_em: null, ultima_em: null, pedido_em: null, pedido_pendente: false, resumo: null,
};
const contexto = (c: Partial<ContextoDaReconciliacao> = {}): ContextoDaReconciliacao => ({ agora: T0, cargaConcluida: true, enviando: false, ...c });
const com = (e: Partial<EstadoDaReconciliacao>): EstadoDaReconciliacao => ({ ...REPOUSO, ...e });

describe("fase do pedido e botão", () => {
  it("em repouso, com a carga concluída: o botão está liberado", () => {
    const v = visaoDaReconciliacao(REPOUSO, contexto());
    assert.equal(v.fase, "livre");
    assert.deepEqual(v.botao, { rotulo: "Reconciliar agora", desabilitado: false });
    assert.equal(v.mensagem, null);
    assert.equal(v.andamento, null);
  });

  it("ao clicar: enviando, botão desligado", () => {
    const v = visaoDaReconciliacao(REPOUSO, contexto({ enviando: true }));
    assert.equal(v.fase, "enviando");
    assert.equal(v.botao.desabilitado, true);
    assert.match(v.mensagem!.texto, /Enviando/);
  });

  it("pedido pendente: 'pedido enviado; o coletor começa no próximo passo' e botão desligado", () => {
    const v = visaoDaReconciliacao(com({ pedido_em: iso(-5_000), pedido_pendente: true }), contexto());
    assert.equal(v.fase, "aguardando");
    assert.deepEqual(v.botao, { rotulo: "Pedido enviado", desabilitado: true });
    assert.equal(v.mensagem!.texto, TEXTO_DO_PEDIDO_ENVIADO);
    assert.equal(v.mensagem!.tom, "info");
  });

  it("pedido que demora a ser atendido: a mensagem explica a espera e vira aviso", () => {
    const v = visaoDaReconciliacao(com({ pedido_em: iso(-DEMORA_DO_PEDIDO_MS), pedido_pendente: true }), contexto());
    assert.equal(v.mensagem!.tom, "alerta");
    assert.match(v.mensagem!.texto, /^Pedido enviado; o coletor começa no próximo passo\. Ainda não começou/);
    assert.match(v.mensagem!.texto, /menor prioridade/);
    const cedo = visaoDaReconciliacao(com({ pedido_em: iso(-DEMORA_DO_PEDIDO_MS + 1_000), pedido_pendente: true }), contexto());
    assert.equal(cedo.mensagem!.texto, TEXTO_DO_PEDIDO_ENVIADO);
  });

  it("varredura em andamento: botão desligado, mesmo sem pedido pendente", () => {
    const v = visaoDaReconciliacao(com({ em_andamento: true, etapa: "lendo", percentual: 10 }), contexto());
    assert.equal(v.fase, "em_andamento");
    assert.deepEqual(v.botao, { rotulo: "Reconciliando…", desabilitado: true });
  });

  it("em andamento vence o pedido pendente; enviando vence os dois", () => {
    const e = com({ em_andamento: true, etapa: "lendo", pedido_pendente: true, pedido_em: iso(-1_000) });
    assert.equal(faseDoPedido(e, contexto()), "em_andamento");
    assert.equal(faseDoPedido(e, contexto({ enviando: true })), "enviando");
  });

  it("carga inicial em andamento: botão desligado com o motivo; um pedido já feito diz que espera a carga", () => {
    const v = visaoDaReconciliacao(SEM_VARREDURA, contexto({ cargaConcluida: false }));
    assert.equal(v.fase, "carga_em_andamento");
    assert.equal(v.botao.desabilitado, true);
    assert.match(v.mensagem!.texto, /carga inicial ainda não terminou/);
    const pedido = visaoDaReconciliacao(com({ ...SEM_VARREDURA, pedido_em: iso(-1000), pedido_pendente: true }), contexto({ cargaConcluida: false }));
    assert.equal(pedido.fase, "aguardando");
    assert.match(pedido.mensagem!.texto, /depois da carga inicial/);
  });

  it("antes da primeira reconciliação: livre, sem andamento e com o texto de vazio", () => {
    const v = visaoDaReconciliacao(SEM_VARREDURA, contexto());
    assert.equal(v.botao.desabilitado, false);
    assert.equal(v.ultima.concluida_em, null);
    assert.equal(v.ultima.vazio, "Nenhuma varredura foi concluída ainda.");
    assert.deepEqual(v.ultima.resumo, []);
  });

  it("acompanha o pedido do começo ao fim: pendente, em andamento, concluída", () => {
    const pedido = iso(-60_000);
    const passos = [
      com({ pedido_em: pedido, pedido_pendente: true }),
      com({ pedido_em: pedido, em_andamento: true, etapa: "lendo", percentual: 40, varredura_iniciada_em: iso(-50_000), ultima_em: iso(-1_800_000) }),
      com({ pedido_em: pedido, em_andamento: true, etapa: "painel", percentual: 100, varredura_iniciada_em: iso(-50_000) }),
      com({ pedido_em: pedido, varredura_iniciada_em: iso(-50_000), ultima_em: iso(-8_000) }),
    ];
    assert.deepEqual(passos.map((p) => visaoDaReconciliacao(p, contexto()).fase), ["aguardando", "em_andamento", "em_andamento", "livre"]);
    const fim = visaoDaReconciliacao(passos[3]!, contexto());
    assert.equal(fim.mensagem!.tom, "ok");
    assert.match(fim.mensagem!.texto, /varredura terminou/);
    assert.equal(fim.ultima.atendeu_pedido, true);
    assert.equal(fim.botao.desabilitado, false);
  });

  it("a varredura pedida começou e não terminou: avisa e libera pedir de novo", () => {
    const v = visaoDaReconciliacao(com({ pedido_em: iso(-3_600_000 + 1_000), varredura_iniciada_em: iso(-3_000_000), ultima_em: iso(-7_200_000) }), contexto());
    assert.equal(v.fase, "livre");
    assert.equal(v.mensagem!.tom, "alerta");
    assert.match(v.mensagem!.texto, /não terminou/);
    assert.equal(v.ultima.atendeu_pedido, false);
  });

  it("clique recusado pela API (pedido com menos de 30 s): explica, sem travar o botão", () => {
    const v = visaoDaReconciliacao(REPOUSO, contexto({ recusado: true }));
    assert.equal(v.botao.desabilitado, false);
    assert.match(v.mensagem!.texto, /um pedido a cada 30 s/);
  });
});

describe("varredura em andamento", () => {
  it("lendo: etapa 1 de 3 e progresso offset × total", () => {
    const v = visaoDaReconciliacao(com({ em_andamento: true, etapa: "lendo", varredura_offset: 1000, total_inicial: 2000, percentual: 50, varredura_iniciada_em: iso(-30_000) }), contexto());
    assert.equal(v.andamento!.numero, "Etapa 1 de 3");
    assert.equal(v.andamento!.rotulo, "Lendo a lista de entregas");
    assert.deepEqual(v.andamento!.progresso, { texto: "1.000 de 2.000 (50%)", percentual: 50 });
    assert.equal(v.andamento!.iniciada_em, iso(-30_000));
  });

  it("percentual com vírgula decimal; offset além do total é limitado", () => {
    const v = visaoDaReconciliacao(com({ em_andamento: true, etapa: "lendo", varredura_offset: 2100, total_inicial: 2015, percentual: 99.5 }), contexto());
    assert.equal(v.andamento!.progresso!.texto, "2.015 de 2.015 (99,5%)");
  });

  it("candidatas e painel: sem barra de progresso", () => {
    const c = visaoDaReconciliacao(com({ em_andamento: true, etapa: "candidatas", percentual: 100 }), contexto());
    assert.equal(c.andamento!.numero, "Etapa 2 de 3");
    assert.equal(c.andamento!.progresso, null);
    assert.match(c.andamento!.rotulo, /sumiram da lista/);
    const p = visaoDaReconciliacao(com({ em_andamento: true, etapa: "painel", percentual: 100 }), contexto());
    assert.equal(p.andamento!.numero, "Etapa 3 de 3");
    assert.match(p.andamento!.rotulo, /painel/);
  });

  it("total desconhecido: sem barra, sem divisão por zero", () => {
    for (const total of [null, 0]) {
      const v = visaoDaReconciliacao(com({ em_andamento: true, etapa: "lendo", varredura_offset: 5, total_inicial: total, percentual: null }), contexto());
      assert.equal(v.andamento!.progresso, null);
    }
  });

  it("etapa que esta versão não conhece: aparece literal, sem número, sem quebrar", () => {
    const v = visaoDaReconciliacao(com({ em_andamento: true, etapa: "etapa_nova" }), contexto());
    assert.equal(v.andamento!.numero, null);
    assert.equal(v.andamento!.rotulo, "Etapa etapa_nova");
    assert.equal(v.fase, "em_andamento");
  });
});

describe("resumo da última varredura", () => {
  it("texto legível, com plural e tom por item", () => {
    const u = visaoDaReconciliacao(REPOUSO, contexto()).ultima;
    assert.equal(u.duracao, "42 s");
    assert.deepEqual(u.resumo.map((l) => l.texto), [
      "2.016 entregas lidas",
      "3 divergências encontradas e atualizadas",
      "2 entregas sumiram da lista e foram conferidas",
      "1 marcada como ausente no portal",
      "contagens conferem com o painel",
    ]);
    assert.deepEqual(u.resumo.map((l) => l.tom), ["neutro", "info", "neutro", "alerta", "ok"]);
  });

  it("singular e zeros", () => {
    const u = visaoDaReconciliacao(com({ resumo: { entregas: 1, divergencias: 1, candidatas: 1, ausentes_marcadas: 0, painel_confere: false, duracao_s: 125 } }), contexto()).ultima;
    assert.deepEqual(u.resumo.map((l) => l.texto), [
      "1 entrega lida", "1 divergência encontrada e atualizada", "1 entrega sumiu da lista e foi conferida",
      "nenhuma marcada como ausente", "contagens diferentes do painel",
    ]);
    assert.equal(u.resumo.at(-1)!.tom, "alerta");
    assert.equal(u.duracao, "2 min 05 s");
    const zero = visaoDaReconciliacao(com({ resumo: { entregas: 0, divergencias: 0, candidatas: 0, ausentes_marcadas: 0, painel_confere: true, duracao_s: null } }), contexto()).ultima;
    assert.equal(zero.resumo[1]!.texto, "nenhuma divergência com a base");
    assert.equal(zero.resumo[2]!.texto, "nenhuma entrega sumiu da lista");
    assert.equal(zero.duracao, null);
  });

  it("chaves ausentes (nulas) somem; resumo sem nenhuma chave diz isso; sem resumo também", () => {
    const parcial = visaoDaReconciliacao(com({ resumo: { entregas: 10, divergencias: null, candidatas: null, ausentes_marcadas: null, painel_confere: null, duracao_s: null } }), contexto()).ultima;
    assert.deepEqual(parcial.resumo.map((l) => l.texto), ["10 entregas lidas"]);
    assert.equal(parcial.vazio, null);
    const vazio = visaoDaReconciliacao(com({ resumo: { entregas: null, divergencias: null, candidatas: null, ausentes_marcadas: null, painel_confere: null, duracao_s: null } }), contexto()).ultima;
    assert.equal(vazio.vazio, "O resumo desta varredura veio sem números.");
    const semResumo = visaoDaReconciliacao(com({ resumo: null }), contexto()).ultima;
    assert.equal(semResumo.vazio, "O coletor não registrou o resumo desta varredura.");
    assert.equal(semResumo.concluida_em, REPOUSO.ultima_em);
  });
});

describe("formatarDuracao", () => {
  it("segundos, minutos e horas", () => {
    assert.equal(formatarDuracao(0.4), "0 s");
    assert.equal(formatarDuracao(59.6), "1 min");
    assert.equal(formatarDuracao(42), "42 s");
    assert.equal(formatarDuracao(60), "1 min");
    assert.equal(formatarDuracao(185), "3 min 05 s");
    assert.equal(formatarDuracao(3_725), "1 h 02 min");
    assert.equal(formatarDuracao(-5), "0 s");
  });
});
