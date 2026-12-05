/** Regras puras da interface (sem navegador nem React). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatarData, ordenarStatus, rotuloStatus } from "../src/formato.ts";
import {
  caixaPrecisaDeSincronizar,
  codigosQueMudaram,
  descreverErro,
  deveSolicitar,
  destaquesAtivos,
  DESTAQUE_MS,
  explicarEspera,
  MAX_PEDIDOS,
  registrarDestaques,
} from "../src/logica.ts";

describe("destaque de linhas", () => {
  it("só marca o que mudou ou entrou, e só entre consultas da mesma lista", () => {
    const antes = new Map([["A", "t1"], ["B", "t1"]]);
    const depois = new Map([["A", "t1"], ["B", "t2"], ["C", "t1"]]);
    assert.deepEqual(codigosQueMudaram(antes, depois), ["B", "C"]);
    assert.deepEqual(codigosQueMudaram(null, depois), [], "primeira carga não destaca nada");
  });

  it("cada código tem o seu prazo e o destaque sempre acaba", () => {
    let prazos = registrarDestaques(new Map(), ["A"], 1_000);
    assert.deepEqual([...destaquesAtivos(prazos, 1_000 + DESTAQUE_MS - 1)], ["A"]);
    assert.deepEqual([...destaquesAtivos(prazos, 1_000 + DESTAQUE_MS)], [], "vence no prazo, sem timer");
    // Uma segunda atualização não prende o primeiro destaque nem encurta o segundo.
    prazos = registrarDestaques(prazos, ["B"], 3_000);
    assert.deepEqual([...destaquesAtivos(prazos, 3_000)].sort(), ["A", "B"]);
    assert.deepEqual([...destaquesAtivos(prazos, 1_000 + DESTAQUE_MS)], ["B"]);
    // Mudar de novo renova o prazo do mesmo código.
    prazos = registrarDestaques(prazos, ["B"], 6_000);
    assert.deepEqual([...destaquesAtivos(prazos, 6_000 + DESTAQUE_MS - 1)], ["B"]);
  });

  it("registrar descarta os prazos vencidos (o mapa não cresce sem limite)", () => {
    const prazos = registrarDestaques(registrarDestaques(new Map(), ["A", "B"], 0), ["C"], 10 * DESTAQUE_MS);
    assert.deepEqual([...prazos.keys()], ["C"]);
  });
});

describe("caixa de busca", () => {
  it("não sobrescreve a caixa quando a URL já tem o que foi digitado (espaço final preservado)", () => {
    assert.equal(caixaPrecisaDeSincronizar("ab", "ab "), false);
    assert.equal(caixaPrecisaDeSincronizar("ab", " ab"), false);
    assert.equal(caixaPrecisaDeSincronizar("", ""), false);
  });
  it("sincroniza quando a mudança veio de fora", () => {
    assert.equal(caixaPrecisaDeSincronizar("novo", "ab"), true);
    assert.equal(caixaPrecisaDeSincronizar("", "ab"), true);
  });
});

describe("pedido de atualização", () => {
  const novo = { feitos: 0, ultimoFalhou: false, emAndamento: false };
  it("pede uma vez ao abrir uma entrega pendente, e nunca sem histórico pendente", () => {
    assert.equal(deveSolicitar(true, novo), true);
    assert.equal(deveSolicitar(false, novo), false);
    assert.equal(deveSolicitar(true, { feitos: 1, ultimoFalhou: false, emAndamento: false }), false, "deu certo: não repete");
    assert.equal(deveSolicitar(true, { feitos: 1, ultimoFalhou: false, emAndamento: true }), false);
  });
  it("repete o que falhou, no máximo MAX_PEDIDOS por abertura", () => {
    assert.equal(MAX_PEDIDOS, 3);
    assert.equal(deveSolicitar(true, { feitos: 1, ultimoFalhou: true, emAndamento: false }), true);
    assert.equal(deveSolicitar(true, { feitos: 2, ultimoFalhou: true, emAndamento: false }), true);
    assert.equal(deveSolicitar(true, { feitos: 3, ultimoFalhou: true, emAndamento: false }), false);
    assert.equal(deveSolicitar(true, { feitos: 1, ultimoFalhou: true, emAndamento: true }), false, "um por vez");
  });
});

describe("explicarEspera", () => {
  const hora = (iso: string) => `H(${iso})`;
  const agora = Date.parse("2026-12-05T10:00:00Z");
  it("diz que o portal falhou quando há backoff no futuro", () => {
    const t = explicarEspera({ estado: "pendente", tentativas: 2, proxima_tentativa_em: "2026-12-05T10:05:00.000Z" }, agora, hora);
    assert.match(t!, /Nova tentativa às H\(2026-12-05T10:05:00.000Z\) \(o portal falhou para esta entrega\)/);
  });
  it("não explica nada sem falha, ou com o backoff já vencido", () => {
    assert.equal(explicarEspera(null, agora, hora), null);
    assert.equal(explicarEspera({ estado: "pendente", tentativas: 0, proxima_tentativa_em: "2026-12-05T10:05:00Z" }, agora, hora), null);
    assert.equal(explicarEspera({ estado: "pendente", tentativas: 2, proxima_tentativa_em: "2026-12-05T09:59:00Z" }, agora, hora), null);
  });
  it("esgotada: o portal falhou várias vezes", () => {
    assert.match(explicarEspera({ estado: "esgotada", tentativas: 6, proxima_tentativa_em: "2026-12-05T09:00:00Z" }, agora, hora)!, /falhou 6 vezes/);
  });
});

describe("descreverErro", () => {
  it("distingue API fora do ar, banco indisponível e erro do servidor", () => {
    assert.match(descreverErro(0, "x"), /fora do ar/);
    assert.match(descreverErro(503, "x"), /banco de dados está indisponível/);
    assert.match(descreverErro(500, "x"), /Erro no servidor \(500\)/);
    assert.equal(descreverErro(404, "Entrega não encontrada."), "Entrega não encontrada.");
  });
});

describe("formatação", () => {
  it("previsão de entrega nunca volta um dia", () => {
    assert.equal(formatarData("2026-12-07"), "07/12/2026");
    assert.equal(formatarData(null), "—");
  });
  it("status desconhecido sai literal e vai depois dos conhecidos", () => {
    assert.equal(rotuloStatus("entregue"), "Entregue");
    assert.equal(rotuloStatus("retida_fiscalizacao"), "retida_fiscalizacao");
    assert.deepEqual(ordenarStatus([{ status: "zzz" }, { status: "entregue" }, { status: "coletada" }]).map((s) => s.status), ["coletada", "entregue", "zzz"]);
  });
});
