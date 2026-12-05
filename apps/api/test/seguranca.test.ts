/** Redação de segredos e normalização de dados estranhos: roda sem banco. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contadoresNumericos, detalhesSeguros, redigir, REDIGIDO } from "../src/seguranca.ts";

describe("redigir", () => {
  const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";
  it("troca JWT, Bearer, rc_rt, cookies e /envio/<link> por <REDIGIDO>", () => {
    assert.equal(redigir(`token ${JWT} fim`), `token ${REDIGIDO} fim`);
    assert.equal(redigir("Authorization: Bearer abc.def-123"), `Authorization: ${REDIGIDO}`);
    assert.equal(redigir("sessao rc_rt=abc123; Path=/"), `sessao ${REDIGIDO}; Path=/`);
    assert.equal(redigir("Set-Cookie: rc_rt=abc; HttpOnly\noutra linha"), `${REDIGIDO}\noutra linha`);
    assert.equal(redigir("Cookie: a=b; c=d"), REDIGIDO);
    assert.equal(redigir("GET /api/_/envio/Xy9-segredo?x=1 falhou"), `GET /api/_${REDIGIDO}?x=1 falhou`);
  });
  it("não mexe em texto comum", () => {
    const comum = "429 Too Many Requests (aguardando 3 s); envio de e-mail; cookie expirado";
    assert.equal(redigir(comum), comum);
  });
});

describe("detalhesSeguros", () => {
  it("só objetos passam; o resto vira {}", () => {
    for (const v of [null, undefined, "texto", 3, [1, 2], true]) assert.deepEqual(detalhesSeguros(v), {});
    assert.deepEqual(detalhesSeguros({ a: 1, b: { c: "rc_rt=zzz" } }), { a: 1, b: { c: REDIGIDO } });
  });
});

describe("contadoresNumericos", () => {
  it("aceita só números, achata aninhados e descarta o resto", () => {
    const saida = contadoresNumericos({ a: 1, b: "x", c: { d: 2, e: { f: 3 }, g: false }, h: [1], i: null, j: NaN, token_x: 9 });
    assert.deepEqual(saida, { a: 1, "c.d": 2, "c.e.f": 3 });
    assert.deepEqual(contadoresNumericos("texto"), {});
    assert.deepEqual(contadoresNumericos(null), {});
  });
});
