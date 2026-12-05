/** Política do intervalo do incremental: função pura, testada sozinha (sem banco nem portal). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FAIXAS_PADRAO, faixasDoAmbiente, lerFaixa, proximoIntervalo, type EntradaPolitica } from "../src/politica-incremental.ts";

const base: EntradaPolitica = { agora: 1_000_000, ultimaMudancaEm: null, interfaceAtivaEm: null, modo: "demo", sorteio: 0 };

describe("política do incremental", () => {
  it("valores do plano: demo 5–10 s, repouso 30–60 s, sorteado dentro da faixa", () => {
    assert.equal(proximoIntervalo(base), 5_000);
    assert.equal(proximoIntervalo({ ...base, sorteio: 0.5 }), 7_500);
    assert.equal(proximoIntervalo({ ...base, sorteio: 0.999999 }), 10_000);
    assert.equal(proximoIntervalo({ ...base, modo: "repouso" }), 30_000);
    assert.equal(proximoIntervalo({ ...base, modo: "repouso", sorteio: 1 }), 60_000);
  });

  it("pura: mesma entrada, mesma saída; sorteio fora de [0,1] é limitado", () => {
    assert.equal(proximoIntervalo({ ...base, sorteio: 0.3 }), proximoIntervalo({ ...base, sorteio: 0.3 }));
    assert.equal(proximoIntervalo({ ...base, sorteio: -2 }), 5_000);
    assert.equal(proximoIntervalo({ ...base, sorteio: 7 }), 10_000);
  });

  it("mudança recente e interface ativa ainda não mudam o ritmo (decisão pendente)", () => {
    const comSinais = { ...base, sorteio: 0.4, ultimaMudancaEm: base.agora - 1_000, interfaceAtivaEm: base.agora };
    assert.equal(proximoIntervalo(comSinais), proximoIntervalo({ ...base, sorteio: 0.4 }));
  });

  it("faixas configuráveis por ambiente; valor inválido cai no padrão", () => {
    assert.deepEqual(lerFaixa("2-4", [1, 2]), [2_000, 4_000]);
    assert.deepEqual(lerFaixa(" 1.5 - 3 ", [1, 2]), [1_500, 3_000]);
    for (const ruim of [undefined, "", "abc", "10-5", "0-0", "5"]) assert.deepEqual(lerFaixa(ruim, [1, 2]), [1, 2], String(ruim));
    assert.deepEqual(faixasDoAmbiente({}), FAIXAS_PADRAO);
    const f = faixasDoAmbiente({ INCREMENTAL_DEMO_S: "2-3", INCREMENTAL_REPOUSO_S: "20-40" });
    assert.deepEqual(f, { demo: [2_000, 3_000], repouso: [20_000, 40_000] });
    assert.equal(proximoIntervalo({ ...base, sorteio: 1 }, f), 3_000);
  });
});
