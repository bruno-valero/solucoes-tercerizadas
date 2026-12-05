/**
 * Modo de espera: a conta em preparação (liberado=false), encerrada (encerrado=true), recusada no
 * login (acesso_expirado, conta_nao_ativada) ou o portal fora do ar. O coletor entra em espera com
 * o motivo, consulta de novo sozinho e retoma; o laço nunca termina por causa do portal.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { criarAmbiente, esperarAte, esperarModo, modoAtual, PULAR, rodarColetor } from "./apoio.ts";

describe("estado da conta e modo de espera", { skip: PULAR }, () => {
  for (const [campo, valor, motivo] of [
    ["liberado", false, /preparando o ambiente \(liberado=false\)/],
    ["encerrado", true, /período de acesso às entregas terminou/],
  ] as const) {
    it(`${campo}=${valor}: entra em espera com a sessão existente (sem novo login) e retoma sozinho`, async () => {
      const amb = await criarAmbiente();
      const c = rodarColetor(amb);
      try {
        await esperarModo(amb, "operando");
        amb.portal.controle.conta.definir({ [campo]: valor });
        await esperarModo(amb, "espera");
        assert.match((await modoAtual(amb)).motivo_modo ?? "", motivo);

        // Continua consultando /conta/estado em espera, com a sessão de antes.
        const consultas = amb.requisicoes("conta");
        await esperarAte(() => amb.requisicoes("conta") >= consultas + 2, 5_000, "novas consultas em espera");
        assert.equal(amb.requisicoes("login"), 1, "nenhum login novo em espera");

        amb.portal.controle.conta.definir({ [campo]: !valor });
        await esperarModo(amb, "operando");
        assert.ok(amb.log.linhas.some((l) => /conta liberada de novo: retomando/.test(l)));
        const [e] = await amb.banco.sql<{ conta_estado: Record<string, unknown> }[]>`select conta_estado from estado_coletor`;
        assert.equal(e!.conta_estado.liberado, true);
        assert.equal("envio_link" in e!.conta_estado, false, "envio_link nunca vai para o banco");
      } finally {
        await c.parar();
        await amb.fechar();
      }
    });
  }

  for (const [nome, ajuste, codigo] of [
    ["encerrada", { encerrado: true }, /terminou|acesso_expirado/],
    ["não ativada", { ativada: false }, /conta_nao_ativada/],
  ] as const) {
    it(`sem sessão e conta ${nome}: login recusado → espera; login raro; retoma quando a conta volta`, async () => {
      const amb = await criarAmbiente();
      amb.portal.controle.conta.definir(ajuste);
      const c = rodarColetor(amb, { sessao: { adiamentoContaMs: 700 } });
      try {
        await esperarModo(amb, "espera");
        assert.match((await modoAtual(amb)).motivo_modo ?? "", codigo);
        assert.equal(amb.requisicoes("login"), 1);
        const [s] = await amb.banco.sql<{ login_bloqueado_ate: Date | null }[]>`select login_bloqueado_ate from sessao_portal`;
        assert.ok(s!.login_bloqueado_ate, "o próximo login foi adiado (e o adiamento está no banco)");
        await new Promise((r) => setTimeout(r, 400));
        assert.equal(amb.requisicoes("login"), 1, "nenhum login durante o adiamento");

        amb.portal.controle.conta.definir({ encerrado: false, ativada: true });
        await esperarModo(amb, "operando", 5_000);
        assert.equal(amb.requisicoes("login"), 2);
      } finally {
        await c.parar();
        await amb.fechar();
      }
    });
  }

  it("variante: a conta encerrada barra também /auth/renovar (403): espera, mantém o cookie, retoma sem login", async () => {
    // Hipótese do falso (efeitoConta.renovar): o real nunca foi visto encerrado. A defesa vale nos dois casos.
    const amb = await criarAmbiente({ tokenTtlMs: 1_500, efeitoConta: { renovar: true } });
    const c = rodarColetor(amb);
    try {
      await esperarModo(amb, "operando");
      amb.portal.controle.conta.definir({ encerrado: true });
      await esperarModo(amb, "espera");
      // O token vence; a renovação responde 403 e o coletor segue em espera, sem tentar login.
      const renovacoes = amb.requisicoes("renovar");
      await new Promise((r) => setTimeout(r, 2_000));
      assert.ok(amb.requisicoes("renovar") > renovacoes, "tentou renovar (e levou 403) durante a espera");
      assert.equal((await modoAtual(amb)).modo, "espera");
      assert.equal(amb.requisicoes("login"), 1);
      const [s] = await amb.banco.sql<{ cookie_rt: string | null }[]>`select cookie_rt from sessao_portal`;
      assert.ok(s!.cookie_rt, "cookie mantido: a conta pode voltar");

      amb.portal.controle.conta.definir({ encerrado: false });
      await esperarModo(amb, "operando");
      assert.equal(amb.requisicoes("login"), 1, "retomou pela renovação, sem login");
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });

  it("portal em manutenção por um tempo: o laço segue com backoff e se recupera sozinho", async () => {
    const amb = await criarAmbiente();
    const c = rodarColetor(amb, { intervalos: { cicloMs: 50, contaMs: 50, esperaMs: 200, lockMs: 100, erroBaseMs: 50, erroTetoMs: 200 } });
    try {
      await esperarModo(amb, "operando");
      amb.portal.controle.falhas.ativar("manutencao_503");
      await esperarAte(() => amb.log.linhas.some((l) => /o ciclo tenta de novo em/.test(l)), 5_000, "falha registrada");
      amb.portal.controle.falhas.desligar("manutencao_503");
      await esperarAte(async () => {
        const [l] = await amb.banco.sql<{ estado: string }[]>`select estado from saude_rotas where rota = 'conta'`;
        return l!.estado === "ok";
      }, 5_000, "conta ok de novo");
      assert.equal((await modoAtual(amb)).modo, "operando");
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });
});
