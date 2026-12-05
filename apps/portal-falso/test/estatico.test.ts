/** O front-end original é servido em `/`, com fallback de SPA fora de `/api` e `/_controle`. */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { subir } from "../apoio/ajuda.ts";

const BUNDLE = join(import.meta.dirname, "../../../bundle");
const c = await subir({ totalGeradas: 20 });

describe("front-end", () => {
  it("/ devolve o index.html do portal", async () => {
    const r = await c.pedir("GET", "/", { cliente: null });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(r.texto, /RotaCerta \| Portal do Embarcador/);
  });

  it("serve os assets com o tipo certo", async () => {
    const js = readdirSync(join(BUNDLE, "assets")).find((f) => f.endsWith(".js")) as string;
    const css = readdirSync(join(BUNDLE, "assets")).find((f) => f.endsWith(".css")) as string;
    const rJs = await c.pedir("GET", `/assets/${js}`, { cliente: null });
    assert.equal(rJs.status, 200);
    assert.match(rJs.headers.get("content-type") ?? "", /javascript/);
    const rCss = await c.pedir("GET", `/assets/${css}`, { cliente: null });
    assert.match(rCss.headers.get("content-type") ?? "", /css/);
    assert.equal((await c.pedir("GET", "/favicon.svg", { cliente: null })).status, 200);
  });

  it("rotas da SPA caem no index.html; arquivo inexistente com extensão dá 404", async () => {
    for (const rota of ["/login", "/entregas", "/ocorrencias", "/entrega/algum-link"]) {
      const r = await c.pedir("GET", rota, { cliente: null });
      assert.equal(r.status, 200, rota);
      assert.match(r.texto, /<div id="root">/);
    }
    assert.equal((await c.pedir("GET", "/assets/nao-existe.js", { cliente: null })).status, 404);
  });

  it("/api desconhecido e /_controle desconhecido não caem no fallback", async () => {
    const api = await c.pedir("GET", "/api/outra", { cliente: null });
    assert.equal(api.status, 404);
    assert.deepEqual(api.corpo, { detail: "Not Found" });
    const controle = await c.pedir("GET", "/_controle/nao-existe", { cliente: null });
    assert.equal(controle.status, 404);
    assert.equal(controle.corpo.erro, "nao_encontrado");
  });

  it("não deixa sair da pasta do bundle", async () => {
    const r = await fetch(`${c.portal.url}/..%2F..%2Fpackage.json`);
    assert.notEqual(r.status, 200);
    assert.doesNotMatch(await r.text(), /rotacerta-sync/);
  });
});
