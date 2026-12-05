import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CAMINHO_ENTREGAS, CAMINHO_OCORRENCIAS, filtrosDe, hrefDaLista, hrefDoDetalhe, paginaDe } from "../src/navegacao.ts";

describe("página inicial e atalhos antigos", () => {
  it("abre o painel na raiz e usa caminhos próprios para as outras telas", () => {
    assert.deepEqual(paginaDe("/"), { tipo: "painel" });
    assert.deepEqual(paginaDe("/entregas"), { tipo: "lista", caminho: CAMINHO_ENTREGAS });
    assert.deepEqual(paginaDe("/sincronizacao"), { tipo: "sincronizacao" });
    assert.equal(hrefDaLista({ recorte: "em_transito", uf: "SP" }), "/entregas?recorte=em_transito&uf=SP");
  });

  it("continua abrindo as páginas e os filtros dos endereços anteriores", () => {
    assert.deepEqual(paginaDe("/#painel"), { tipo: "painel" });
    assert.deepEqual(paginaDe("/#sincronizacao"), { tipo: "sincronizacao" });
    assert.deepEqual(paginaDe("/?status=ocorrencia"), { tipo: "lista", caminho: CAMINHO_ENTREGAS });
    assert.deepEqual(paginaDe("/?entrega=RC%2012"), { tipo: "detalhe", caminho: CAMINHO_ENTREGAS, codigo: "RC 12" });
  });
});

describe("filtros de entregas na URL", () => {
  it("recupera todos os filtros ao reabrir um link", () => {
    const url = hrefDaLista({
      pagina: 3, recorte: "em_transito", uf: "SP", desde: "2026-12-05T09:30",
      busca: "São Paulo 123", ordenar: "-atualizado_em", ausentes: true,
    });
    assert.deepEqual(filtrosDe(url), {
      pagina: 3, status: "", recorte: "em_transito", uf: "SP", desde: "2026-12-05T09:30",
      busca: "São Paulo 123", ordenar: "-atualizado_em", ausentes: true,
    });
  });

  it("preserva o status literal e ignora campos inválidos sem perder os válidos", () => {
    const filtros = filtrosDe("/?pagina=0&desde=2026-02-30T12:00&uf=ZZ&status=novo%3Astatus&recorte=errado");
    assert.equal(filtros.pagina, 1);
    assert.equal(filtros.desde, "");
    assert.equal(filtros.uf, "");
    assert.equal(filtros.status, "novo:status");
    assert.equal(filtros.recorte, "");
  });
});

describe("ocorrências na URL", () => {
  it("mantém o status fixo mesmo quando a URL pede outro status ou recorte", () => {
    const filtros = filtrosDe("/ocorrencias?status=entregue&recorte=em_transito&uf=SP&pagina=2");
    assert.equal(filtros.status, "ocorrencia");
    assert.equal(filtros.recorte, "");
    assert.equal(filtros.uf, "SP");
    assert.equal(filtros.pagina, 2);
    assert.equal(hrefDaLista(filtros, CAMINHO_OCORRENCIAS), "/ocorrencias?pagina=2&uf=SP");
    assert.equal(hrefDaLista({}, CAMINHO_OCORRENCIAS), "/ocorrencias");
  });

  it("identifica a tela e conserva o contexto nos links do detalhe", () => {
    assert.deepEqual(paginaDe("/ocorrencias/?busca=RC"), { tipo: "lista", caminho: CAMINHO_OCORRENCIAS });
    assert.deepEqual(paginaDe(hrefDoDetalhe("RC 12", CAMINHO_OCORRENCIAS)), {
      tipo: "detalhe", caminho: CAMINHO_OCORRENCIAS, codigo: "RC 12",
    });
    assert.equal(hrefDoDetalhe("RC 12"), "/entregas?entrega=RC%2012");
  });
});
