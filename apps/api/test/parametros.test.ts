/** Parâmetros da lista: roda sem banco. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ParametrosListaApi } from "@rotacerta/contratos";

describe("ParametrosListaApi", () => {
  it("aplica os padrões do portal: página 1, 20 por página, -criado_em, sem ausentes", () => {
    const p = ParametrosListaApi.parse({});
    assert.deepEqual(p, { pagina: 1, por_pagina: 20, ordenar: "-criado_em", incluir_ausentes: false });
  });

  it("converte texto da URL em números e booleano", () => {
    const p = ParametrosListaApi.parse({ pagina: "3", por_pagina: "100", incluir_ausentes: "true", busca: "  abc " });
    assert.equal(p.pagina, 3);
    assert.equal(p.por_pagina, 100);
    assert.equal(p.incluir_ausentes, true);
    assert.equal(p.busca, "abc");
  });

  it("recusa página zero, mais de 100 por página e ordenação desconhecida", () => {
    assert.equal(ParametrosListaApi.safeParse({ pagina: "0" }).success, false);
    assert.equal(ParametrosListaApi.safeParse({ por_pagina: "101" }).success, false);
    assert.equal(ParametrosListaApi.safeParse({ ordenar: "codigo; drop table entregas" }).success, false);
  });
});
