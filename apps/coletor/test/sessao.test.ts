/**
 * Sessão contra o portal falso: reaproveitamento no reinício, renovação proativa, rotação do cookie
 * persistida (inclusive com reinício no meio), 401 token_expirado, sessão invalidada pelo controle,
 * limite_excedido no login (persistido), orçamento de logins e credenciais recusadas.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ErroConta, ErroCredenciais, ErroLoginBloqueado, ErroPortal } from "../src/erros.ts";
import { criarAmbiente, loginOk, PULAR, servidorStub, type Ambiente } from "./apoio.ts";

async function sessaoSalva(amb: Ambiente) {
  const [l] = await amb.banco.sql<
    { cookie_rt: string | null; access_token: string | null; expira_em: Date | null; login_bloqueado_ate: Date | null; logins_total: number }[]
  >`select cookie_rt, access_token, expira_em, login_bloqueado_ate, logins_total from sessao_portal where id = 1`;
  return l!;
}

/** Simula um token vencido do ponto de vista do coletor (sem mexer no portal). */
async function vencerTokenNoBanco(amb: Ambiente) {
  await amb.banco.sql`update sessao_portal set expira_em = now() - interval '1 minute'`;
}

describe("sessão", { skip: PULAR }, () => {
  it("login grava a sessão; um reinício a reaproveita sem novo login; token vencido renova pelo cookie", async () => {
    const amb = await criarAmbiente();
    try {
      const a = amb.montar();
      await a.sessao.carregar();
      const token = await a.sessao.token();
      assert.equal(amb.requisicoes("login"), 1);
      const s1 = await sessaoSalva(amb);
      assert.equal(s1.access_token, token);
      assert.ok(s1.cookie_rt);
      assert.equal(s1.logins_total, 1);

      // "Reinício": peças novas sobre o mesmo banco. Token ainda válido → nenhuma requisição de sessão.
      const b = amb.montar();
      await b.sessao.carregar();
      assert.equal(await b.sessao.token(), token);
      await b.portal.estadoConta();
      assert.equal(amb.requisicoes("login"), 1);
      assert.equal(amb.requisicoes("renovar"), 0);
      assert.ok(amb.log.linhas.some((l) => /sessão salva reaproveitada/.test(l)));

      // Reinício com o token vencido: renova pelo cookie salvo, ainda sem login.
      await vencerTokenNoBanco(amb);
      const c = amb.montar();
      await c.sessao.carregar();
      await c.portal.estadoConta();
      assert.equal(amb.requisicoes("login"), 1);
      assert.equal(amb.requisicoes("renovar"), 1);
      const s2 = await sessaoSalva(amb);
      assert.notEqual(s2.cookie_rt, s1.cookie_rt, "cookie trocado e regravado");
      assert.ok(amb.log.linhas.some((l) => /token renovado \(cookie trocado e regravado/.test(l)));
    } finally {
      await amb.fechar();
    }
  });

  it("renovação proativa: garantir() renova dentro da margem; token() ainda não (sem depender do relógio real)", async () => {
    const amb = await criarAmbiente();
    try {
      const a = amb.montar();
      await a.sessao.token();
      // "Reinício" com o token a 30 s do fim: fora da margem de 5 s de token(), dentro da de 60 s de garantir().
      await amb.banco.sql`update sessao_portal set expira_em = now() + interval '30 seconds'`;
      const b = amb.montar();
      await b.sessao.carregar();
      await b.sessao.token();
      assert.equal(amb.requisicoes("renovar"), 0);
      await b.sessao.garantir();
      assert.equal(amb.requisicoes("renovar"), 1);
      await b.sessao.garantir(); // token novo, longe do fim: nada a fazer
      assert.equal(amb.requisicoes("renovar"), 1);
      await b.portal.estadoConta();
      assert.equal(amb.requisicoes("login"), 1);
    } finally {
      await amb.fechar();
    }
  });

  it("uma renovação por vez: pedidos simultâneos compartilham a mesma", async () => {
    const amb = await criarAmbiente();
    try {
      const p = amb.montar();
      await p.sessao.token();
      p.sessao.invalidarToken();
      const tokens = await Promise.all([p.sessao.token(), p.sessao.token(), p.sessao.token()]);
      assert.equal(new Set(tokens).size, 1);
      assert.equal(amb.requisicoes("renovar"), 1);
    } finally {
      await amb.fechar();
    }
  });

  it("rotação do cookie: o cookie novo é gravado antes do corpo; reinício no meio não gasta login", async () => {
    const amb = await criarAmbiente();
    try {
      const a = amb.montar({ http: { tentativas: 2 } });
      await a.sessao.token();
      const original = (await sessaoSalva(amb)).cookie_rt;

      // A renovação chega com o cookie novo nos cabeçalhos, mas o corpo vem truncado, sempre.
      amb.portal.controle.falhas.ativar("json_truncado", { alvo: "renovar" });
      a.sessao.invalidarToken();
      await assert.rejects(a.sessao.token(), (e: unknown) => e instanceof ErroPortal && e.tipo === "json_invalido");
      const gravado = (await sessaoSalva(amb)).cookie_rt;
      assert.notEqual(gravado, original, "o cookie trocado foi gravado mesmo sem corpo válido");
      assert.equal(amb.requisicoes("renovar"), 2, "a 2ª tentativa usou o cookie da 1ª (senão seria 401)");
      assert.equal(amb.requisicoes("login"), 1, "falha de rede/corpo não vira login");

      // "O processo caiu aqui." O portal volta; o próximo processo renova com o cookie salvo.
      amb.portal.controle.falhas.desligar("json_truncado");
      await vencerTokenNoBanco(amb);
      const b = amb.montar();
      await b.sessao.carregar();
      await b.portal.estadoConta();
      assert.equal(amb.requisicoes("login"), 1, "nenhum login extra");
      assert.equal(amb.requisicoes("renovar"), 3);
    } finally {
      await amb.fechar();
    }
  });

  it("401 token_expirado numa rota autenticada: renova e repete uma vez", async () => {
    // Protocolo manual: o token vence no portal sem o coletor saber (relógios divergentes).
    const amb = await criarAmbiente({ relogio: { protocolo: "manual" } });
    try {
      const p = amb.montar();
      await p.sessao.token();
      amb.portal.controle.avancar(10 * 60_000);
      const conta = await p.portal.estadoConta();
      assert.equal(conta.liberado, true);
      assert.equal(amb.requisicoes("renovar"), 1);
      assert.equal(amb.requisicoes("login"), 1);
      assert.ok(amb.log.linhas.some((l) => /401 token_expirado em conta: renovando a sessão e repetindo uma vez/.test(l)));
    } finally {
      await amb.fechar();
    }
  });

  it("sessão invalidada pelo controle: renovação recusada → login → repete", async () => {
    const amb = await criarAmbiente();
    try {
      const p = amb.montar();
      await p.sessao.token();
      amb.portal.controle.sessoes.invalidarTodas();
      const conta = await p.portal.estadoConta();
      assert.equal(conta.encerrado, false);
      assert.equal(amb.requisicoes("login"), 2);
      assert.equal(amb.requisicoes("renovar"), 1);
      assert.ok(amb.log.linhas.some((l) => /renovação recusada \(401 sessao_invalida\)/.test(l)));
      assert.equal((await sessaoSalva(amb)).logins_total, 2);
    } finally {
      await amb.fechar();
    }
  });

  for (const retryAfter of [true, false]) {
    it(`limite_excedido no login (${retryAfter ? "com" : "sem"} Retry-After): login_bloqueado_ate persistido e respeitado, inclusive após reinício`, async () => {
      const amb = await criarAmbiente({ limiteLogin: { max: 1, janelaMs: 300_000 }, retryAfter });
      try {
        const p = amb.montar({ sessao: { bloqueioBaseMs: 120_000 } });
        await p.sessao.token();
        amb.portal.controle.sessoes.invalidarTodas();
        p.sessao.invalidarToken();
        await assert.rejects(p.portal.estadoConta(), ErroLoginBloqueado);
        const bloqueio = (await sessaoSalva(amb)).login_bloqueado_ate;
        assert.ok(bloqueio, "bloqueio gravado");
        const restante = bloqueio.getTime() - Date.now();
        // Com Retry-After o falso pede a janela do login (300 s; mais até 250 ms de folga do leitor
        // compartilhado); sem, vale o backoff base (120 s aqui).
        if (retryAfter) assert.ok(restante > 290_000 && restante <= 300_250, String(restante));
        else assert.ok(restante > 110_000 && restante <= 120_000, String(restante));
        assert.equal(amb.requisicoes("login"), 2);

        // Nova tentativa e novo processo: nenhuma requisição de login enquanto durar o bloqueio.
        await assert.rejects(p.sessao.token(), ErroLoginBloqueado);
        const q = amb.montar();
        await q.sessao.carregar();
        await assert.rejects(q.sessao.token(), ErroLoginBloqueado);
        assert.equal(amb.requisicoes("login"), 2);
      } finally {
        await amb.fechar();
      }
    });
  }

  it("orçamento de logins por hora: esgotado, recusa sem requisição", async () => {
    const amb = await criarAmbiente();
    try {
      const p = amb.montar({ sessao: { loginsPorHora: 2 } });
      for (let i = 0; i < 2; i++) {
        amb.portal.controle.sessoes.invalidarTodas();
        p.sessao.invalidarToken();
        await p.portal.estadoConta().catch(() => {});
      }
      assert.equal(amb.requisicoes("login"), 2);
      amb.portal.controle.sessoes.invalidarTodas();
      p.sessao.invalidarToken();
      await assert.rejects(p.portal.estadoConta(), (e: unknown) => e instanceof ErroLoginBloqueado && /orçamento de 2 logins/.test(e.causa));
      assert.equal(amb.requisicoes("login"), 2);
    } finally {
      await amb.fechar();
    }
  });

  it("credenciais recusadas: ErroCredenciais, um único login", async () => {
    const amb = await criarAmbiente();
    try {
      const p = amb.montar({ sessao: { senha: "errada" } });
      await assert.rejects(p.sessao.token(), ErroCredenciais);
      assert.equal(amb.requisicoes("login"), 1);
      assert.ok(!amb.log.linhas.join("\n").includes("errada"), "senha fora do log");
    } finally {
      await amb.fechar();
    }
  });
});

describe("sessão: falhas sem resposta, renovação e classificação do login", { skip: PULAR }, () => {
  const bloqueioRestante = async (amb: Ambiente) => {
    const b = (await sessaoSalva(amb)).login_bloqueado_ate;
    return b ? b.getTime() - Date.now() : 0;
  };

  for (const [nome, preparar] of [
    ["5xx", (amb: Ambiente) => amb.portal.controle.falhas.ativar("erro_500", { alvo: "login", probabilidade: 1 })],
    ["503 em HTML", (amb: Ambiente) => amb.portal.controle.falhas.ativar("manutencao_503", { alvo: "login" })],
  ] as const) {
    it(`login com ${nome}: não gasta orçamento; espaçamento gravado antes; nem retentativa nem reinício fazem rajada`, async () => {
      const amb = await criarAmbiente();
      try {
        preparar(amb);
        const p = amb.montar();
        await assert.rejects(p.sessao.token(), ErroPortal);
        assert.equal(p.sessao.loginsNaHora, 0, "falha sem resposta da aplicação não conta no orçamento");
        const restante = await bloqueioRestante(amb);
        assert.ok(restante > 55_000 && restante <= 60_000, `espaçamento de 60 s (${restante})`);
        // De novo, no mesmo processo e depois de um "reinício": nenhuma requisição de login.
        await assert.rejects(p.sessao.token(), ErroLoginBloqueado);
        const q = amb.montar();
        await q.sessao.carregar();
        await assert.rejects(q.sessao.token(), ErroLoginBloqueado);
        assert.equal(amb.requisicoes("login"), 1);
      } finally {
        await amb.fechar();
      }
    });
  }

  it("login sem rede (porta fechada): não gasta orçamento; o espaçamento dobra a cada falha seguida", async () => {
    const amb = await criarAmbiente();
    try {
      const p = amb.montar({ baseUrl: "http://127.0.0.1:9", sessao: { espacamentoLoginMs: 300 } });
      await assert.rejects(p.sessao.token(), (e: unknown) => e instanceof ErroPortal && e.tipo === "rede");
      const primeiro = await bloqueioRestante(amb);
      assert.ok(primeiro > 0 && primeiro <= 300, String(primeiro));
      await new Promise((r) => setTimeout(r, 400));
      await assert.rejects(p.sessao.token(), ErroPortal);
      const segundo = await bloqueioRestante(amb);
      assert.ok(segundo > 400 && segundo <= 600, `dobrou: ${segundo}`);
      assert.equal(p.sessao.loginsNaHora, 0);
    } finally {
      await amb.fechar();
    }
  });

  for (const [status, corpo] of [
    [400, { erro: "cliente_nao_suportado" }],
    [404, { erro: "nao_encontrado" }],
    [302, ""],
    [409, { erro: "conflito" }],
  ] as const) {
    it(`renovação ${status}: ErroPortal, cookie mantido, nenhum login`, async () => {
      const amb = await criarAmbiente();
      const stub = await servidorStub((r) => (r.caminho.endsWith("/auth/renovar") ? { status, corpo } : loginOk()));
      try {
        await amb.banco.sql`update sessao_portal set cookie_rt = 'cookie-salvo', cookie_expira_em = now() + interval '1 hour',
          access_token = 'velho', expira_em = now() - interval '1 minute'`;
        const p = amb.montar({ baseUrl: stub.url });
        await p.sessao.carregar();
        await assert.rejects(p.sessao.token(), (e: unknown) => e instanceof ErroPortal && e.rota === "renovar" && e.status === status);
        assert.equal((await sessaoSalva(amb)).cookie_rt, "cookie-salvo");
        assert.equal(stub.pedidos.filter((x) => x.caminho.endsWith("/auth/sessao")).length, 0);
      } finally {
        await stub.fechar();
        await amb.fechar();
      }
    });
  }

  it("renovação 400 com código sessao_invalida: a sessão morreu → login", async () => {
    const amb = await criarAmbiente();
    const stub = await servidorStub((r) =>
      r.caminho.endsWith("/auth/renovar") ? { status: 400, corpo: { erro: "sessao_invalida" } } : loginOk("cookie-do-login"),
    );
    try {
      await amb.banco.sql`update sessao_portal set cookie_rt = 'cookie-salvo', access_token = 'velho', expira_em = now() - interval '1 minute'`;
      const p = amb.montar({ baseUrl: stub.url });
      await p.sessao.carregar();
      await p.sessao.token();
      assert.equal((await sessaoSalva(amb)).cookie_rt, "cookie-do-login");
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });

  it("login classificado pelo código: limite_excedido com 401 → bloqueio persistido (não parado)", async () => {
    const amb = await criarAmbiente();
    const stub = await servidorStub(() => ({ status: 401, corpo: { erro: "limite_excedido", mensagem: "Aguarde" } }));
    try {
      const p = amb.montar({ baseUrl: stub.url, sessao: { bloqueioBaseMs: 120_000 } });
      await assert.rejects(p.sessao.token(), ErroLoginBloqueado);
      const restante = await bloqueioRestante(amb);
      assert.ok(restante > 110_000 && restante <= 120_000, String(restante));
      assert.equal(p.sessao.loginsNaHora, 1, "a aplicação respondeu: conta no orçamento");
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });

  it("login 401 sem código (HTML de proxy): ErroPortal com espaçamento, nunca ErroCredenciais; não gasta orçamento", async () => {
    const amb = await criarAmbiente();
    const stub = await servidorStub(() => ({ status: 401, corpo: "<html>401 Authorization Required</html>" }));
    try {
      const p = amb.montar({ baseUrl: stub.url });
      await assert.rejects(p.sessao.token(), (e: unknown) => e instanceof ErroPortal && !(e instanceof ErroCredenciais));
      assert.ok((await bloqueioRestante(amb)) > 55_000);
      assert.equal(p.sessao.loginsNaHora, 0);
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });

  it("login 403 da conta: adiamento escalonado (1º curto, 2º o dobro)", async () => {
    const amb = await criarAmbiente();
    amb.portal.controle.conta.definir({ encerrado: true });
    try {
      const p = amb.montar({ sessao: { adiamentoContaMs: 300 } });
      await assert.rejects(p.sessao.token(), (e: unknown) => e instanceof ErroConta && e.codigo === "acesso_expirado");
      const primeiro = await bloqueioRestante(amb);
      assert.ok(primeiro > 0 && primeiro <= 300, String(primeiro));
      await new Promise((r) => setTimeout(r, 400));
      await assert.rejects(p.sessao.token(), ErroConta);
      const segundo = await bloqueioRestante(amb);
      assert.ok(segundo > 400 && segundo <= 600, String(segundo));
    } finally {
      await amb.fechar();
    }
  });

  it("login 200 sem Set-Cookie: aviso no log e alerta aberto", async () => {
    const amb = await criarAmbiente();
    const stub = await servidorStub(() => ({ ...loginOk(), cabecalhos: {} }));
    try {
      const p = amb.montar({ baseUrl: stub.url });
      await p.sessao.token();
      assert.ok(amb.log.linhas.some((l) => /login respondeu 200 sem o cookie rc_rt/.test(l)));
      const [a] = await amb.banco.sql<{ chave: string }[]>`select chave from alertas where resolvido_em is null`;
      assert.equal(a?.chave, "login_sem_cookie");
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });
});
