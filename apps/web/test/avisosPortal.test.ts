/** Regra de exibição da faixa de aviso do portal (domínio, sem React). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { faixasDoPortal, type AvisoPortal } from "../src/dominio/avisosPortal.ts";

const hora = (iso: string) => (iso === "2026-12-05T12:12:00.000Z" ? "09:12" : `H(${iso})`);
const mudanca: AvisoPortal = { id: 1, tipo: "mudanca_no_portal", rota: "lista", evidencia: "campo ultima_ocorrencia ausente", desde: "2026-12-05T12:12:00.000Z" };
const descontinuacao: AvisoPortal = { id: 2, tipo: "portal_descontinuacao", rota: "detalhe", evidencia: "Sun, 31 Dec 2026 23:59:59 GMT", desde: "2026-12-05T12:12:00.000Z" };

describe("faixasDoPortal", () => {
  it("sem alertas abertos não há faixa (some quando o alerta é resolvido)", () => {
    assert.deepEqual(faixasDoPortal([], hora), []);
  });

  it("mudança técnica: faixa vermelha com a rota, a evidência e a hora", () => {
    const [f, ...resto] = faixasDoPortal([mudanca], hora);
    assert.equal(resto.length, 0);
    assert.equal(f!.gravidade, "erro");
    assert.equal(
      f!.texto,
      "O portal parece ter mudado algo técnico (rota lista: campo ultima_ocorrencia ausente). Os dados podem estar desatualizados desde 09:12. É preciso estudar a mudança.",
    );
  });

  it("descontinuação: faixa amarela de aviso, sem dizer que os dados estão velhos", () => {
    const [f] = faixasDoPortal([descontinuacao], hora);
    assert.equal(f!.gravidade, "alerta");
    assert.match(f!.texto, /O portal anunciou a descontinuação de rota detalhe \(Sun, 31 Dec 2026/);
    assert.doesNotMatch(f!.texto, /desatualizados/);
  });

  it("mudança vem antes de descontinuação, mesmo se chegar depois", () => {
    const faixas = faixasDoPortal([descontinuacao, mudanca], hora);
    assert.deepEqual(faixas.map((f) => f.gravidade), ["erro", "alerta"]);
    assert.equal(new Set(faixas.map((f) => f.chave)).size, 2, "chaves únicas");
  });

  it("tolera rota e evidência ausentes", () => {
    const [m] = faixasDoPortal([{ ...mudanca, rota: null, evidencia: null }], hora);
    assert.match(m!.texto, /\(rota não identificada\)\. Os dados/);
    const [d] = faixasDoPortal([{ ...descontinuacao, rota: null, evidencia: null }], hora);
    assert.match(d!.texto, /descontinuação de um recurso\. Planeje/);
  });

  it("tipo desconhecido não gera faixa", () => {
    assert.deepEqual(faixasDoPortal([{ ...mudanca, tipo: "outro_alerta" }], hora), []);
  });
});
