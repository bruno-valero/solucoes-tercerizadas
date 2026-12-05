/** Política do intervalo do incremental: função pura, testada sozinha (sem banco nem portal). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { haAtividade, proximoIntervalo, RITMO_PADRAO, ritmoDoAmbiente, type EntradaPolitica } from "../src/politica-incremental.ts";

const T = 1_000_000_000;
const base: EntradaPolitica = { agora: T, ultimaMudancaEm: null, interfaceAtivaEm: null, modo: "demo", sorteio: 0 };

describe("política do incremental (ritmo adaptativo)", () => {
  it("repouso ~30 s; interface ativa há < 30 s → ~10 s; mudança nos últimos 2 min → ~10 s", () => {
    assert.equal(proximoIntervalo(base), 30_000);
    assert.equal(proximoIntervalo({ ...base, interfaceAtivaEm: T - 5_000 }), 10_000);
    assert.equal(proximoIntervalo({ ...base, interfaceAtivaEm: T - 31_000 }), 30_000, "interface parada há mais de 30 s");
    assert.equal(proximoIntervalo({ ...base, ultimaMudancaEm: T - 60_000 }), 10_000);
    assert.equal(proximoIntervalo({ ...base, ultimaMudancaEm: T - 121_000 }), 30_000, "mudança antiga");
    assert.equal(haAtividade({ ...base, interfaceAtivaEm: T - 1_000 }), true);
  });

  it("jitter só para cima (até +20%) e nunca abaixo do mínimo de 10 s", () => {
    assert.equal(proximoIntervalo({ ...base, sorteio: 1 }), 36_000);
    assert.equal(proximoIntervalo({ ...base, interfaceAtivaEm: T, sorteio: 0.5 }), 11_000);
    for (const sorteio of [0, 0.25, 0.5, 0.75, 1, -3]) {
      assert.ok(proximoIntervalo({ ...base, interfaceAtivaEm: T, sorteio }) >= 10_000);
    }
    // Mesmo configurado para pedir menos, o mínimo vale.
    assert.equal(proximoIntervalo({ ...base, interfaceAtivaEm: T }, { ...RITMO_PADRAO, ativoMs: 2_000 }), 10_000);
  });

  it("MODO_COLETOR=repouso dobra os intervalos", () => {
    assert.equal(proximoIntervalo({ ...base, modo: "repouso" }), 60_000);
    assert.equal(proximoIntervalo({ ...base, modo: "repouso", interfaceAtivaEm: T }), 20_000);
  });

  it("pura: mesma entrada, mesma saída", () => {
    const e = { ...base, sorteio: 0.37, ultimaMudancaEm: T - 10_000 };
    assert.equal(proximoIntervalo(e), proximoIntervalo({ ...e }));
  });

  it("configurável por ambiente; inválido cai no padrão", () => {
    assert.deepEqual(ritmoDoAmbiente({}), RITMO_PADRAO);
    const c = ritmoDoAmbiente({
      INCREMENTAL_REPOUSO_S: "40",
      INCREMENTAL_ATIVO_S: "12",
      INCREMENTAL_MINIMO_S: "11",
      INTERFACE_ATIVA_JANELA_S: "20",
      MUDANCA_RECENTE_JANELA_S: "90",
      INCREMENTAL_JITTER: "0",
    });
    assert.deepEqual(c, { repousoMs: 40_000, ativoMs: 12_000, minimoMs: 11_000, janelaInterfaceMs: 20_000, janelaMudancaMs: 90_000, jitter: 0 });
    assert.deepEqual(ritmoDoAmbiente({ INCREMENTAL_REPOUSO_S: "abc", INCREMENTAL_JITTER: "5" }), RITMO_PADRAO);
    assert.equal(proximoIntervalo({ ...base, sorteio: 1 }, c), 40_000);
  });
});
