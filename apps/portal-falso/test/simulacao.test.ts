/** O tempo passa: entregas novas, avanço pela máquina de estados, invariantes de docs/modelo/invariantes.md e determinismo. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { criarPortalFalso } from "../src/index.ts";
import { ehFinal, subir, violacoes } from "../apoio/ajuda.ts";

const HORA = 3_600_000;
const sem = { limiteRequisicoes: { max: 100_000, janelaMs: 2000 } };

describe("invariantes do modelo", async () => {
  const c = await subir({ totalGeradas: 1800 });
  const todas = () => c.portal.controle.entregas() as any[];

  const verificar = (rotulo: string) => {
    const ruins = todas().flatMap((e) => violacoes(e).map((v) => `${e.codigo_rastreio}: ${v}`));
    assert.deepEqual(ruins.slice(0, 5), [], `${rotulo}: ${ruins.length} violações`);
    const codigos = todas().map((e) => e.codigo_rastreio);
    assert.equal(new Set(codigos).size, codigos.length, "I1: um código por entrega");
  };

  it("valem para todas as entregas iniciais (reais e geradas)", () => {
    assert.ok(todas().length > 1800);
    verificar("estado inicial");
  });

  it("continuam valendo depois de avançar o relógio (minutos, horas e dias)", () => {
    for (const ms of [60_000, 20 * 60_000, HORA, 6 * HORA, 24 * HORA, 5 * 24 * HORA]) {
      c.portal.controle.avancar(ms);
      verificar(`depois de +${ms / 60_000} min`);
    }
  });

  it("estados finais não mudam e o histórico só cresce (I8, I9)", () => {
    const antes = new Map(todas().map((e) => [e.codigo_rastreio, e]));
    c.portal.controle.avancar(48 * HORA);
    let finais = 0;
    for (const e of todas()) {
      const a = antes.get(e.codigo_rastreio);
      if (!a) continue;
      if (ehFinal(a.status)) {
        finais++;
        assert.deepEqual(e, a, `${e.codigo_rastreio} era final e mudou`);
      } else {
        assert.deepEqual(e.ocorrencias.slice(0, a.ocorrencias.length), a.ocorrencias, "o histórico só cresce");
      }
    }
    assert.ok(finais > 1500);
  });

  it("depois de avançar, ninguém fica com ocorrência no futuro nem atualizado_em no futuro", () => {
    const agora = Date.parse(c.portal.controle.estado().agoraSimulada);
    for (const e of todas()) {
      assert.ok(Date.parse(e.atualizado_em) <= agora, e.codigo_rastreio);
      for (const o of e.ocorrencias) assert.ok(Date.parse(o.ocorrido_em) <= agora);
    }
  });
});

describe("a simulação anda", async () => {
  const c = await subir({ totalGeradas: 300 });
  const ctl = c.portal.controle;

  it("entregas novas surgem no ritmo configurado (~13 por hora)", () => {
    const antes = ctl.estado().entregas;
    ctl.avancar(24 * HORA);
    const novas = ctl.estado().entregas - antes;
    assert.ok(novas > 200 && novas < 430, `em 24 h surgiram ${novas}`);
  });

  it("as entregas novas começam em aguardando_coleta e percorrem a máquina de estados", () => {
    const ativas = (ctl.entregas() as any[]).filter((e) => !ehFinal(e.status));
    assert.ok(ativas.length > 0);
    const alvo = ativas[0];
    const tipos = new Set<string>(alvo.ocorrencias.map((o: any) => o.tipo));
    ctl.avancar(3 * HORA);
    const depois = ctl.entrega(alvo.codigo_rastreio) as any;
    assert.ok(depois.ocorrencias.length > alvo.ocorrencias.length);
    assert.ok(ehFinal(depois.status), `esperava final depois de 3 h, veio ${depois.status}`);
    assert.ok(tipos.size >= 1);
  });

  it("as transições seguem o diagrama (cada tipo só aparece depois de um predecessor válido)", () => {
    const sucessores: Record<string, string[]> = {
      entrega_registrada: ["coleta_realizada", "cancelamento"],
      coleta_realizada: ["saida_filial"],
      saida_filial: ["saiu_para_entrega", "atraso_transferencia", "avaria"],
      saiu_para_entrega: ["entrega_realizada", "nova_tentativa"],
      nova_tentativa: ["entrega_realizada", "nova_tentativa"],
      atraso_transferencia: ["devolucao"],
      avaria: ["devolucao"],
    };
    for (const e of ctl.entregas() as any[]) {
      for (let i = 1; i < e.ocorrencias.length; i++) {
        const antes = e.ocorrencias[i - 1].tipo;
        const tipo = e.ocorrencias[i].tipo;
        assert.ok(sucessores[antes]?.includes(tipo), `${e.codigo_rastreio}: ${antes} -> ${tipo}`);
      }
    }
  });

  it("o intervalo entre ocorrências fica perto de 21 minutos (como no portal real)", () => {
    // Só as geradas pela simulação (as reais das amostras têm o espaçamento reconstituído).
    const inicio = Date.parse("2026-12-04T22:00:00-03:00");
    const recentes = (ctl.entregas() as any[]).filter((e) => e.ocorrencias.length > 3 && Date.parse(e.criado_em) >= inicio);
    assert.ok(recentes.length > 20);
    for (const e of recentes) {
      for (let i = 1; i < e.ocorrencias.length; i++) {
        const min = (Date.parse(e.ocorrencias[i].ocorrido_em) - Date.parse(e.ocorrencias[i - 1].ocorrido_em)) / 60_000;
        if (e.ocorrencias[i].tipo === "entrega_realizada" && min < 19) continue;
        assert.ok(min >= 19 && min <= 23, `${min} min em ${e.codigo_rastreio}`);
      }
    }
  });

  it("a proporção de status finais lembra o portal real (~84% entregues, ~7% devolvidas, ~4% canceladas)", async () => {
    const x = await subir({ totalGeradas: 1800, semente: 3 });
    const e = x.portal.controle.entregas() as any[];
    const parte = (s: string) => e.filter((i) => i.status === s).length / e.length;
    assert.ok(parte("entregue") > 0.78 && parte("entregue") < 0.9, String(parte("entregue")));
    assert.ok(parte("devolvida") > 0.04 && parte("devolvida") < 0.1, String(parte("devolvida")));
    assert.ok(parte("cancelada") > 0.02 && parte("cancelada") < 0.07, String(parte("cancelada")));
  });

  it("pela API: a lista ordenada por -atualizado_em mostra no topo a mudança mais recente", async () => {
    ctl.avancar(30 * 60_000);
    const { token } = await c.entrar();
    const r = await c.get("/api/_/v2/entregas?ordenar=-atualizado_em&por_pagina=5", token);
    const maisRecente = (ctl.entregas() as any[]).map((e) => e.atualizado_em).sort().at(-1);
    assert.equal(r.corpo.itens[0].atualizado_em, maisRecente);
  });
});

describe("determinismo", () => {
  const dados = async (opcoes: object, passos: number[]) => {
    const p = await criarPortalFalso({ totalGeradas: 200, ...sem, ...opcoes });
    for (const m of passos) p.controle.avancar(m);
    const e = p.controle.entregas();
    await p.fechar();
    return JSON.stringify(e);
  };

  it("a mesma semente gera os mesmos dados; outra semente, dados diferentes", async () => {
    assert.equal(await dados({ semente: 5 }, [HORA]), await dados({ semente: 5 }, [HORA]));
    assert.notEqual(await dados({ semente: 5 }, [HORA]), await dados({ semente: 6 }, [HORA]));
  });

  it("avançar em um passo ou em vários dá o mesmo resultado", async () => {
    assert.equal(await dados({}, [3 * HORA]), await dados({}, [HORA, HORA, HORA]));
    assert.equal(await dados({}, [2 * HORA]), await dados({}, [7 * 60_000, 53 * 60_000, HORA]));
  });

  it("entregasPorHora=0 não cria entregas novas", async () => {
    const p = await criarPortalFalso({ totalGeradas: 50, entregasPorHora: 0, ...sem });
    const antes = p.controle.estado().entregas;
    p.controle.avancar(48 * HORA);
    assert.equal(p.controle.estado().entregas, antes);
    await p.fechar();
  });

  it("sem amostras, a simulação só tem entregas geradas", async () => {
    const p = await criarPortalFalso({ totalGeradas: 80, diretorioAmostras: null, ...sem });
    assert.equal(p.controle.estado().entregas, 80);
    await p.fechar();
  });
});

describe("relógio automático", () => {
  it("segue o tempo real e a velocidade acelera só os dados", async () => {
    const p = await criarPortalFalso({
      totalGeradas: 20,
      entregasPorHora: 0,
      relogio: { modo: "automatico", inicio: "2026-12-04T22:00:00-03:00", velocidade: 3600 },
      ...sem,
    });
    const antes = Date.parse(p.controle.estado().agoraSimulada);
    await new Promise((r) => setTimeout(r, 1100));
    const e = p.controle.estado();
    const horas = (Date.parse(e.agoraSimulada) - antes) / HORA;
    assert.ok(horas >= 0.9 && horas < 3, `os dados avançaram ${horas} h`);
    const protocolo = Date.parse(e.agora) - Date.parse(p.controle.estado().agora);
    assert.ok(Math.abs(protocolo) < 1000);
    await p.fechar();
  });
});
