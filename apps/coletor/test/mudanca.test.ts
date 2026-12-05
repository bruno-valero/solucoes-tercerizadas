/**
 * Detecção de mudança técnica no portal (mudanca.ts): sinais estruturais, persistência (3 seguidos em
 * ≥ 1 min com outra rota saudável), alerta e resolução, Deprecation/Sunset, e a separação de
 * indisponibilidade. O portal falso não produz `{"detail": "Not Found"}` nem `cliente_nao_suportado`
 * por rota: a integração usa o `servidorStub`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ErroPortal } from "../src/erros.ts";
import { criarLogMemoria } from "../src/log.ts";
import { ehRotaInexistente, VigiaPortal } from "../src/mudanca.ts";
import { Portal } from "../src/portal.ts";
import { criarAmbiente, loginOk, PULAR, servidorStub } from "./apoio.ts";

const SINAL = { codigo: "rota_inexistente", status: 404, evidencia: '404 {"detail": "Not Found"}' } as const;

async function alertas(sql: import("@rotacerta/banco").Conexao) {
  return sql<{ chave: string; resolvido_em: Date | null; detalhes: Record<string, unknown> }[]>`
    select chave, resolvido_em, detalhes from alertas order by id`;
}

describe("assinatura de rota inexistente", () => {
  it('só {"detail": "Not Found"}; o 404 da aplicação ({"erro": "nao_encontrado"}) é normal', () => {
    assert.equal(ehRotaInexistente({ detail: "Not Found" }), true);
    assert.equal(ehRotaInexistente({ erro: "nao_encontrado", mensagem: "Entrega não encontrada." }), false);
    assert.equal(ehRotaInexistente("Not Found"), false);
    assert.equal(ehRotaInexistente({ detail: "Method Not Allowed" }), false);
  });
});

describe("vigia de mudança técnica", { skip: PULAR }, () => {
  it("3 sinais seguidos em ≥ 1 min com outra rota saudável → alerta; rota normal → resolvido", async () => {
    const amb = await criarAmbiente();
    try {
      let t = 1_000_000;
      const log = criarLogMemoria();
      const v = new VigiaPortal(amb.banco.sql, log, { agora: () => t });
      await v.normal("conta");
      await v.sinal("lista", SINAL);
      t += 30_000;
      await v.sinal("lista", SINAL);
      assert.equal((await alertas(amb.banco.sql)).length, 0, "2 sinais: ainda não");
      t += 20_000;
      await v.sinal("lista", SINAL);
      assert.equal((await alertas(amb.banco.sql)).length, 0, "3 sinais em 50 s: menos de 1 min, ainda não");
      t += 15_000;
      await v.normal("conta"); // outra rota continua saudável
      await v.sinal("lista", SINAL);
      const [a] = await alertas(amb.banco.sql);
      assert.equal(a!.chave, "mudanca_no_portal:lista");
      assert.equal(a!.detalhes.codigo, "rota_inexistente");
      assert.equal(a!.detalhes.status, 404);
      assert.equal(a!.detalhes.desde, new Date(1_000_000).toISOString());
      assert.ok(log.linhas.some((l) => /o portal parece ter mudado na rota lista: .*PORTAL_PREFIXO_DADOS, PORTAL_CLIENTE/.test(l)));
      await v.sinal("lista", SINAL);
      assert.equal((await alertas(amb.banco.sql)).length, 1, "não duplica enquanto aberto");
      await v.normal("lista");
      assert.ok((await alertas(amb.banco.sql))[0]!.resolvido_em, "resolvido quando a rota volta");
      assert.ok(log.linhas.some((l) => /a rota lista voltou a responder normalmente/.test(l)));
      // Um normal no meio zera a contagem.
      await v.sinal("detalhe", SINAL);
      t += 70_000;
      await v.sinal("detalhe", SINAL);
      await v.normal("detalhe");
      await v.sinal("detalhe", SINAL);
      assert.equal((await alertas(amb.banco.sql)).filter((x) => x.chave === "mudanca_no_portal:detalhe").length, 0);
    } finally {
      await amb.fechar();
    }
  });

  it("sem outra rota saudável (portal fora): sem alerta; cliente_nao_suportado dispensa essa condição", async () => {
    const amb = await criarAmbiente();
    try {
      let t = 0;
      const v = new VigiaPortal(amb.banco.sql, criarLogMemoria(), { agora: () => t });
      for (let i = 0; i < 4; i++, t += 30_000) await v.sinal("lista", SINAL);
      assert.equal((await alertas(amb.banco.sql)).length, 0);
      for (let i = 0; i < 4; i++, t += 30_000) await v.sinal("conta", { codigo: "cliente_nao_suportado", status: 400, evidencia: "400 cliente_nao_suportado" });
      assert.deepEqual((await alertas(amb.banco.sql)).map((a) => a.chave), ["mudanca_no_portal:conta"]);
    } finally {
      await amb.fechar();
    }
  });

  it("Deprecation/Sunset → alerta portal_descontinuacao, uma vez por valor", async () => {
    const amb = await criarAmbiente();
    try {
      const v = new VigiaPortal(amb.banco.sql, criarLogMemoria());
      const h = new Headers({ Deprecation: "true", Sunset: "Wed, 31 Dec 2026 23:59:59 GMT" });
      await v.cabecalhos("lista", h);
      await v.cabecalhos("detalhe", h);
      await v.cabecalhos("lista", new Headers());
      const a = await alertas(amb.banco.sql);
      assert.equal(a.length, 1);
      assert.equal(a[0]!.chave, "portal_descontinuacao");
      assert.equal(a[0]!.detalhes.sunset, "Wed, 31 Dec 2026 23:59:59 GMT");
    } finally {
      await amb.fechar();
    }
  });

  it('integração (stub): 404 {"detail"} numa rota que já respondeu vira sinal e ErroPortal "mudanca", nunca "entrega inexistente"; indisponibilidade não vira sinal', async () => {
    const amb = await criarAmbiente();
    let modoDetalhe: "ok" | "rota" | "nao_encontrado" | "503" = "ok";
    const stub = await servidorStub((p) => {
      if (p.caminho.endsWith("/auth/sessao")) return loginOk();
      if (p.caminho.endsWith("/conta/estado")) return { status: 200, corpo: { liberado: true, encerrado: false } };
      if (p.caminho.includes("/v2/entregas/")) {
        if (modoDetalhe === "rota") return { status: 404, corpo: { detail: "Not Found" } };
        if (modoDetalhe === "nao_encontrado") return { status: 404, corpo: { erro: "nao_encontrado", mensagem: "Entrega não encontrada." } };
        if (modoDetalhe === "503") return { status: 503, corpo: "<html>manutenção</html>" };
        return { status: 200, corpo: { codigo_rastreio: "RCX", ocorrencias: [] } };
      }
      if (p.caminho.includes("/v2/entregas")) return { status: 400, corpo: { erro: "cliente_nao_suportado", mensagem: "Cliente não suportado." } };
      return { status: 404, corpo: { detail: "Not Found" } };
    });
    try {
      const v = new VigiaPortal(amb.banco.sql, amb.log, { minimoMs: 0 });
      const pecas = amb.montar({ baseUrl: stub.url, http: { tentativas: 2 } });
      // Peças com o vigia (o montar padrão não tem).
      const { ClientePortal } = await import("../src/http.ts");
      const cliente = new ClientePortal({ baseUrl: stub.url, timeoutMs: 3_000, backoffBaseMs: 10, backoffTetoMs: 20, tentativas: 2, vigia: v }, amb.log, pecas.telemetria, pecas.limitador);
      const { Sessao } = await import("../src/sessao.ts");
      const sessao = new Sessao(amb.banco.sql, cliente, amb.log, pecas.telemetria, { login: "demo", senha: "demo123" });
      const portal = new Portal(cliente, sessao, amb.log, pecas.telemetria, v);
      const detalhe = () => portal.obterResposta("detalhe", "/v2/entregas/RCX", { aceitar404: true });

      await portal.estadoConta(); // conta saudável
      await detalhe();
      await v.normal("detalhe"); // como o sincronizador faz depois de gravar
      modoDetalhe = "nao_encontrado";
      assert.equal((await detalhe()).status, 404, "o 404 da aplicação é resposta normal (entrega sumiu)");
      const saudeDetalhe = async () => (await amb.banco.sql<{ ultimo_sucesso_em: Date; estado: string }[]>`
        select ultimo_sucesso_em, estado from saude_rotas where rota = 'detalhe'`)[0]!;
      const ultimoSucesso = (await saudeDetalhe()).ultimo_sucesso_em;
      modoDetalhe = "rota";
      for (let i = 0; i < 3; i++) {
        await assert.rejects(detalhe(), (e: unknown) => e instanceof ErroPortal && e.tipo === "mudanca" && e.status === 404);
      }
      const saude = await saudeDetalhe();
      assert.equal(saude.ultimo_sucesso_em.getTime(), ultimoSucesso.getTime());
      assert.equal(saude.estado, "falhando");
      assert.deepEqual((await alertas(amb.banco.sql)).map((a) => a.chave), ["mudanca_no_portal:detalhe"]);

      // Indisponibilidade (503 HTML) repetida: só saúde, nenhum sinal novo.
      modoDetalhe = "503";
      await v.normal("detalhe");
      for (let i = 0; i < 3; i++) await assert.rejects(detalhe(), (e: unknown) => e instanceof ErroPortal && e.tipo === "manutencao");
      assert.equal((await alertas(amb.banco.sql)).filter((a) => !a.resolvido_em).length, 0, "503 não é mudança técnica");

      // 400 cliente_nao_suportado na lista: sinal e ErroPortal "mudanca".
      for (let i = 0; i < 3; i++) {
        await assert.rejects(portal.obterResposta("lista", "/v2/entregas?pagina=1"), (e: unknown) => e instanceof ErroPortal && e.tipo === "mudanca");
      }
      assert.ok((await alertas(amb.banco.sql)).some((a) => a.chave === "mudanca_no_portal:lista" && !a.resolvido_em));
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });

  for (const caso of ["contrato", "envelope"] as const) {
    it(`integração (stub + sincronizador): ${caso === "contrato" ? "a maioria dos itens com o mesmo campo fora do contrato" : "200 sem itens/total"} → alerta; a página volta ao normal → resolvido`, async () => {
      const amb = await criarAmbiente();
      let quebrado = true;
      const item = (i: number) => ({
        codigo_rastreio: `RCST${i}`,
        nota_fiscal: "1",
        pedido_cliente: "1",
        destinatario: { nome: "A", cidade: "B", uf: "SP" },
        origem: { cidade: "C", uf: "PR" },
        peso_kg: 1,
        volumes: 1,
        valor_mercadoria: 1,
        valor_frete: quebrado && caso === "contrato" ? "R$ 1,00" : 1,
        status: "coletada",
        previsao_entrega: "2026-12-07",
        entregue_em: null,
        criado_em: `2026-12-04T10:0${i}:00-03:00`,
        atualizado_em: `2026-12-04T11:0${i}:00-03:00`,
        ultima_ocorrencia: null,
      });
      const stub = await servidorStub((p) => {
        if (p.caminho.endsWith("/auth/sessao")) return loginOk();
        if (p.caminho.includes("/v2/entregas?")) {
          const itens = Array.from({ length: 6 }, (_, i) => item(i));
          if (quebrado && caso === "envelope") return { status: 200, corpo: { resultados: itens } };
          return { status: 200, corpo: { itens, pagina: 1, por_pagina: 50, total: 6, total_paginas: 1 } };
        }
        return { status: 404, corpo: { erro: "nao_encontrado" } };
      });
      try {
        const v = new VigiaPortal(amb.banco.sql, amb.log, { minimoMs: 0 });
        await v.normal("conta");
        const base = amb.montar({ baseUrl: stub.url });
        const portal = new Portal(base.cliente, base.sessao, amb.log, base.telemetria, v);
        const { Sincronizador } = await import("../src/sincronizador.ts");
        const sinc = new Sincronizador(amb.banco.sql, portal, amb.log, async () => {}, { vigia: v, incrementalMs: [0, 0], ociosoMaxMs: 10 });
        // A fase A (e depois o incremental) lê a lista a cada passo.
        for (let i = 0; i < 3; i++) await sinc.passo().catch(() => 0);
        assert.ok((await alertas(amb.banco.sql)).some((a) => a.chave === "mudanca_no_portal:lista" && !a.resolvido_em), amb.log.linhas.join("\n"));
        quebrado = false;
        for (let i = 0; i < 3; i++) await sinc.passo().catch(() => 0);
        assert.ok((await alertas(amb.banco.sql)).every((a) => a.resolvido_em), "resolvido quando a lista volta ao normal");
      } finally {
        await stub.fechar();
        await amb.fechar();
      }
    });
  }
});
