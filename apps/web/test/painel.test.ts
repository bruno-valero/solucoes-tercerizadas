/** Tempo médio do painel: em dias, como o portal, e só com cobertura suficiente de históricos. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COBERTURA_MINIMA_TEMPO_MEDIO, exibicaoTempoMedio } from "../src/dominio/painel.ts";

describe("tempo médio de entrega", () => {
  it("em dias com uma casa, como o portal (21,6 h → 0,9 dias)", () => {
    const e = exibicaoTempoMedio({ horas: 21.6, avaliadas: 1700, elegiveis: 1763 });
    assert.equal(e.valor, "0,9");
    assert.equal(e.unidade, "dias");
  });

  it("no começo da carga dos históricos não mostra a média enviesada (95 de 1.763)", () => {
    const e = exibicaoTempoMedio({ horas: 1.4, avaliadas: 95, elegiveis: 1763 });
    assert.equal(e.valor, "—");
    assert.equal(e.unidade, "aguardando históricos (5%)");
    assert.match(e.detalhe, /95 de 1\.763/);
  });

  it("a média aparece exatamente na cobertura mínima", () => {
    const elegiveis = 1000;
    const avaliadas = Math.round(elegiveis * COBERTURA_MINIMA_TEMPO_MEDIO);
    assert.equal(exibicaoTempoMedio({ horas: 24, avaliadas, elegiveis }).valor, "1");
    assert.equal(exibicaoTempoMedio({ horas: 24, avaliadas, elegiveis }).unidade, "dia");
    assert.equal(exibicaoTempoMedio({ horas: 24, avaliadas: avaliadas - 1, elegiveis }).valor, "—");
  });

  it("sem entregas no período, ou sem nenhuma avaliada", () => {
    assert.equal(exibicaoTempoMedio({ horas: null, avaliadas: 0, elegiveis: 0 }).valor, "—");
    assert.equal(exibicaoTempoMedio({ horas: null, avaliadas: 0, elegiveis: 10 }).unidade, "aguardando históricos (0%)");
  });
});
