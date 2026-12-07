/** Tempo médio do painel: em dias, como o portal; parcial (amarelo) enquanto os históricos chegam. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COBERTURA_MINIMA_TEMPO_MEDIO, exibicaoTempoMedio } from "../src/dominio/painel.ts";

describe("tempo médio de entrega", () => {
  it("em dias com uma casa, como o portal (21,6 h → 0,9 dias), completo", () => {
    const e = exibicaoTempoMedio({ horas: 21.6, avaliadas: 1700, elegiveis: 1763 });
    assert.deepEqual([e.valor, e.unidade, e.parcial], ["0,9", "dias", false]);
  });

  it("no começo da carga mostra o número, marcado como parcial, e o detalhe diz quanto chegou", () => {
    const e = exibicaoTempoMedio({ horas: 1.8, avaliadas: 428, elegiveis: 1765 });
    assert.deepEqual([e.valor, e.unidade, e.parcial], ["0,1", "dias", true]);
    assert.match(e.detalhe, /^Parcial \(24%\): 428 de 1\.765/);
  });

  it("deixa de ser parcial exatamente na cobertura mínima", () => {
    const elegiveis = 1000;
    const avaliadas = Math.round(elegiveis * COBERTURA_MINIMA_TEMPO_MEDIO);
    assert.equal(exibicaoTempoMedio({ horas: 24, avaliadas, elegiveis }).parcial, false);
    assert.equal(exibicaoTempoMedio({ horas: 24, avaliadas, elegiveis }).unidade, "dia");
    assert.equal(exibicaoTempoMedio({ horas: 24, avaliadas: avaliadas - 1, elegiveis }).parcial, true);
  });

  it("sem entregas no período, ou nenhuma avaliada ainda", () => {
    assert.deepEqual([exibicaoTempoMedio({ horas: null, avaliadas: 0, elegiveis: 0 }).valor, exibicaoTempoMedio({ horas: null, avaliadas: 0, elegiveis: 0 }).parcial], ["—", false]);
    assert.equal(exibicaoTempoMedio({ horas: null, avaliadas: 0, elegiveis: 10 }).parcial, true);
  });
});
