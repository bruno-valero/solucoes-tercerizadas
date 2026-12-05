/** As respostas do falso precisam passar nos schemas de `@rotacerta/contratos` e ter a forma das amostras reais. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  CabecalhosLimite,
  ContaEstado,
  ContaPerfil,
  EntregaDetalhe,
  EnvioInfo,
  ErroApi,
  ListaEntregas,
  PainelResumo,
  RespostaSessao,
  STATUS_CONHECIDOS,
  TIPOS_OCORRENCIA_CONHECIDOS,
} from "@rotacerta/contratos";
import { subir } from "../apoio/ajuda.ts";

const AMOSTRAS = join(import.meta.dirname, "../../../amostras-api");
const amostra = (nome: string) => JSON.parse(readFileSync(join(AMOSTRAS, nome), "utf8")).corpo;
const cabecalhos = (h: Headers) => Object.fromEntries(h.entries());

const c = await subir({ totalGeradas: 1800 });
const { token } = await c.entrar();

describe("formato das respostas", () => {
  it("login e renovação passam em RespostaSessao e definem o cookie como o real", async () => {
    const login = await c.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(login.status, 200);
    RespostaSessao.parse(login.corpo);
    assert.deepEqual(Object.keys(login.corpo), Object.keys(amostra("auth_sessao.json")));
    const setCookie = login.headers.getSetCookie()[0] as string;
    assert.match(setCookie, /^rc_rt=[^;]+; HttpOnly; Path=\/api\/_\/auth; Max-Age=28800$/);

    const renovado = await c.pedir("POST", "/api/_/auth/renovar", { cookie: login.cookie as string });
    assert.equal(renovado.status, 200);
    RespostaSessao.parse(renovado.corpo);
  });

  it("conta/estado e conta/perfil têm as chaves da amostra", async () => {
    const estado = await c.get("/api/_/conta/estado", token);
    ContaEstado.parse(estado.corpo);
    assert.deepEqual(Object.keys(estado.corpo), Object.keys(amostra("conta_estado.json")));
    const perfil = await c.get("/api/_/conta/perfil", token);
    ContaPerfil.parse(perfil.corpo);
    assert.deepEqual(Object.keys(perfil.corpo), Object.keys(amostra("conta_perfil.json")));
  });

  it("envio/{link} passa em EnvioInfo", async () => {
    const r = await c.pedir("GET", "/api/_/envio/envio-demo");
    assert.equal(r.status, 200);
    EnvioInfo.parse(r.corpo);
    const inexistente = await c.pedir("GET", "/api/_/envio/outro-link");
    assert.equal(inexistente.status, 404);
  });

  it("painel/resumo passa em PainelResumo, bate com as entregas e tem as chaves da amostra", async () => {
    const r = await c.get("/api/_/v2/painel/resumo", token);
    assert.equal(r.status, 200);
    const painel = PainelResumo.parse(r.corpo);
    assert.deepEqual(Object.keys(r.corpo), Object.keys(amostra("painel_resumo.json")));
    assert.deepEqual(Object.keys(r.corpo.indicadores), Object.keys(amostra("painel_resumo.json").indicadores));
    const entregas = c.portal.controle.entregas() as any[];
    const total = Object.values(painel.por_status).reduce((a, b) => a + b, 0);
    assert.equal(total, entregas.length);
    for (const status of Object.keys(painel.por_status)) {
      assert.equal(painel.por_status[status], entregas.filter((e) => e.status === status).length);
    }
    assert.equal(painel.por_dia.length, 14);
    assert.equal(
      painel.indicadores.em_transito,
      entregas.filter((e) => ["aguardando_coleta", "coletada", "em_transferencia", "em_rota_entrega"].includes(e.status)).length,
    );
    assert.equal(Object.values(painel.por_uf).reduce((a, b) => a + b, 0), painel.indicadores.em_transito);
  });

  it("todas as páginas da lista passam em ListaEntregas, sem campos extras nem faltando", async () => {
    const chavesLista = Object.keys(amostra("entregas_lista.json").itens[0]);
    const chavesOcorrencia = Object.keys(amostra("entregas_lista.json").itens[0].ultima_ocorrencia);
    const vistos = new Set<string>();
    let total = 0;
    for (let pagina = 1; ; pagina++) {
      const r = await c.get(`/api/_/v2/entregas?pagina=${pagina}&por_pagina=50`, token);
      assert.equal(r.status, 200);
      const lista = ListaEntregas.parse(r.corpo);
      total = lista.total;
      for (const item of r.corpo.itens) {
        assert.deepEqual(Object.keys(item), chavesLista);
        assert.deepEqual(Object.keys(item.ultima_ocorrencia), chavesOcorrencia);
        vistos.add(item.codigo_rastreio);
        for (const campo of ["peso_kg", "valor_mercadoria", "valor_frete"]) {
          assert.equal(Math.round(item[campo] * 100) / 100, item[campo], `${campo} com mais de 2 casas`);
        }
      }
      if (pagina >= lista.total_paginas) break;
    }
    assert.equal(vistos.size, total);
    assert.ok(total > 1800, `esperava mais de 1.800 entregas (gerou ${total})`);
  });

  it("o detalhe passa em EntregaDetalhe e tem as chaves da amostra", async () => {
    const lista = await c.get("/api/_/v2/entregas?por_pagina=50", token);
    const chaves = Object.keys(amostra("entrega_detalhe_entregue.json"));
    for (const item of lista.corpo.itens.slice(0, 25)) {
      const r = await c.get(`/api/_/v2/entregas/${item.codigo_rastreio}`, token);
      assert.equal(r.status, 200);
      EntregaDetalhe.parse(r.corpo);
      assert.deepEqual(Object.keys(r.corpo), chaves);
      assert.deepEqual(r.corpo.ultima_ocorrencia, r.corpo.ocorrencias.at(-1));
    }
  });

  it("as entregas reais das amostras estão na simulação, com o mesmo conteúdo", async () => {
    for (const nome of ["entrega_detalhe_ocorrencia.json", "entrega_detalhe_entregue.json", "entrega_detalhe_devolvida.json", "entrega_detalhe_cancelada.json"]) {
      const real = amostra(nome);
      const r = await c.get(`/api/_/v2/entregas/${real.codigo_rastreio}`, token);
      assert.equal(r.status, 200, nome);
      assert.deepEqual(r.corpo, real, nome);
    }
  });

  it("404 de entrega inexistente é idêntico ao real", async () => {
    const r = await c.get("/api/_/v2/entregas/RCINEXISTENTE", token);
    assert.equal(r.status, 404);
    assert.deepEqual(r.corpo, amostra("entrega_detalhe_inexistente.json"));
    assert.deepEqual(r.corpo, { erro: "nao_encontrado", mensagem: "Entrega não encontrada." });
    ErroApi.parse(r.corpo);
  });

  it("a simulação cobre os 8 status e só usa tipos de ocorrência conhecidos", () => {
    const entregas = c.portal.controle.entregas() as any[];
    const status = new Set(entregas.map((e) => e.status));
    for (const s of STATUS_CONHECIDOS) assert.ok(status.has(s), `nenhuma entrega ${s}`);
    for (const e of entregas) for (const o of e.ocorrencias) assert.ok((TIPOS_OCORRENCIA_CONHECIDOS as readonly string[]).includes(o.tipo));
  });

  it("datas no formato do portal e previsao_entrega como data simples", () => {
    for (const e of c.portal.controle.entregas() as any[]) {
      assert.match(e.criado_em, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/);
      assert.match(e.atualizado_em, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/);
      assert.match(e.previsao_entrega, /^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("cabeçalhos de limite passam em CabecalhosLimite nas rotas /v2", async () => {
    const r = await c.get("/api/_/v2/entregas", token);
    const l = CabecalhosLimite.parse(cabecalhos(r.headers));
    assert.equal(l["x-ratelimit-limit"], 100_000);
  });
});
