/**
 * Log do coletor: segredos redigidos e uma mensagem sempre numa linha só (texto do portal com
 * quebra de linha ou ESC não forja linhas nem mexe no terminal). Sem banco nem rede.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { criarLogMemoria, umaLinha } from "../src/log.ts";

describe("log", () => {
  it("quebra de linha vinda do portal não forja uma linha falsa", () => {
    const log = criarLogMemoria();
    log("incremental", "RC1 coletada → x\n2026-12-07 00:00:00 [sessao] login nº 99");
    assert.equal(log.linhas.length, 1);
    assert.equal(log.linhas[0]!.split("\n").length, 1, "uma linha só");
    assert.match(log.linhas[0]!, /coletada → x\\n2026-12-07 00:00:00 \[sessao\] login nº 99$/);
  });

  it("ESC, retorno de carro, DEL e separadores Unicode saem visíveis; tab e acentos ficam", () => {
    assert.equal(umaLinha("a\rb"), "a\\rb");
    assert.equal(umaLinha("\u001b[2Jlimpa"), "\\u001b[2Jlimpa");
    assert.equal(umaLinha("x\u007fy z"), "x\\u007fy\\u2028z");
    assert.equal(umaLinha("a\tb ção → ok"), "a\tb ção → ok");
  });

  it("os segredos continuam redigidos antes do escape (senha, rotativo e JWT)", () => {
    const log = criarLogMemoria();
    log.proteger("s3nh@", true);
    log.proteger("cookie-rotativo-123");
    log("sessao", "senha s3nh@, cookie cookie-rotativo-123, token eyJabcd.efgh1234.ijkl e\nfim");
    assert.equal(log.linhas.length, 1);
    assert.ok(!/s3nh@|cookie-rotativo-123|eyJabcd/.test(log.linhas[0]!), log.linhas[0]);
    assert.match(log.linhas[0]!, /<REDIGIDO>.*<REDIGIDO>.*<REDIGIDO> e\\nfim$/);
  });
});
