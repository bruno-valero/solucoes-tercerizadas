/**
 * Etapa 9: reconciliação. Ausência (remoção, reaparecimento, trava, 404 que não prova nada) e
 * unidades sem coletor (conferência com o painel, 404 aceito como ausência). Os cenários de falha e
 * de retomada durante a varredura estão em `reconciliacao-varredura.test.ts`.
 * Critério I11 (base = portal) ao fim de cada cenário, com as ausentes marcadas.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { compararContagens, descreverDivergencia, mesmaDivergencia } from "../src/contagem.ts";
import { ErroPortal } from "../src/erros.ts";
import {
  alertaAberto,
  ausentes,
  comReconciliacao,
  configDe,
  criarAmbiente,
  divergencias,
  esperarAte,
  esperarConvergencia,
  esperarFilaVazia,
  esperarVarredura,
  estadoVarredura,
  FINAIS,
  loginOk,
  pedirVarredura,
  PULAR,
  RAPIDO,
  rodarColetor,
  servidorStub,
  type Ambiente,
} from "./apoio.ts";
import type { OpcoesColetor } from "../src/coletor.ts";
import type { OpcoesPortalFalso } from "../../portal-falso/src/index.ts";

describe("conferência com o painel (funções puras)", () => {
  it("diferença por status, status que falta = 0, mesma divergência", () => {
    const local = { entregue: 10, cancelada: 2, em_rota_entrega: 1 };
    const portal = { entregue: 11, cancelada: 2, coletada: 0, devolvida: 1 };
    const d = compararContagens(local, portal);
    assert.deepEqual(d, { devolvida: -1, em_rota_entrega: 1, entregue: -1 });
    assert.deepEqual(compararContagens({ a: 1 }, { a: 1, b: 0 }), {});
    assert.equal(mesmaDivergencia(d, { entregue: -1, devolvida: -1, em_rota_entrega: 1 }), true);
    assert.equal(mesmaDivergencia(d, { entregue: -2, devolvida: -1, em_rota_entrega: 1 }), false);
    assert.equal(mesmaDivergencia(d, { entregue: -1 }), false);
    assert.equal(mesmaDivergencia({}, {}), false, "sem divergência não conta como repetição");
    assert.equal(mesmaDivergencia(d, null), false);
    assert.equal(descreverDivergencia({ entregue: -1 }, { entregue: 1745 }, { entregue: 1746 }), "entregue 1.745 × 1.746");
  });
});

describe("404 aceito como prova de ausência e leitura do painel (stub)", { skip: PULAR }, () => {
  it('só o 404 {"erro": "nao_encontrado"} volta; HTML, vazio ou outro código é falha comum; painel tolerante', async () => {
    const amb = await criarAmbiente();
    let detalhe: { status: number; corpo?: unknown } = { status: 404, corpo: { erro: "nao_encontrado", mensagem: "Entrega não encontrada." } };
    let painel: unknown = { por_status: { entregue: 3, cancelada: 0 }, campo_novo: 1 };
    const stub = await servidorStub((p) => {
      if (p.caminho.endsWith("/auth/sessao")) return loginOk();
      if (p.caminho.includes("/v2/entregas/")) return detalhe;
      if (p.caminho.endsWith("/v2/painel/resumo")) return { status: 200, corpo: painel };
      return { status: 404, corpo: { detail: "Not Found" } };
    });
    try {
      const { portal } = amb.montar({ baseUrl: stub.url, http: { tentativas: 1 } });
      const ler = () => portal.obterResposta("detalhe", "/v2/entregas/RCX", { aceitar404: true });
      assert.equal((await ler()).status, 404);
      for (const outro of [
        { status: 404, corpo: "<html><body>404 Not Found</body></html>" },
        { status: 404 },
        { status: 404, corpo: { erro: "outro_erro" } },
      ]) {
        detalhe = outro;
        await assert.rejects(ler(), (e: unknown) => e instanceof ErroPortal && e.tipo === "http" && e.status === 404, JSON.stringify(outro));
      }
      assert.deepEqual(await portal.painelPorStatus("/v2"), { entregue: 3, cancelada: 0 }, "campo novo fora de por_status não atrapalha");
      painel = { por_status: { entregue: "três" } };
      await assert.rejects(portal.painelPorStatus("/v2"), (e: unknown) => e instanceof ErroPortal && e.tipo === "envelope");
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });
});

/** Sobe falso + coletor com a reconciliação, espera a carga e a primeira varredura, roda `corpo`. */
async function cenario(
  corpo: (amb: Ambiente, primeira: number) => Promise<void>,
  { portal = {}, coletor = comReconciliacao() }: { portal?: OpcoesPortalFalso; coletor?: Partial<OpcoesColetor> } = {},
): Promise<void> {
  const amb = await criarAmbiente({ totalGeradas: 150, ...portal });
  const c = rodarColetor(amb, coletor);
  try {
    await esperarConvergencia(amb);
    const r = await esperarVarredura(amb, 0);
    assert.equal(r.completa, true);
    assert.equal(r.painel_confere, true, "painel confere na primeira varredura");
    assert.equal(r.ausentes_marcadas, 0);
    await esperarFilaVazia(amb); // a releitura das não finais da primeira varredura
    await corpo(amb, r.varredura);
  } catch (e) {
    console.log(amb.log.linhas.filter((l) => !/\[detalhes\] \d/.test(l)).slice(-40).join("\n"));
    throw e;
  } finally {
    try { await c.parar(); } finally { await amb.fechar(); }
  }
}

const ehFinal = (e: Record<string, unknown>) => FINAIS.includes(e.status as string);

describe("reconciliação: ausência", { skip: PULAR }, () => {
  it("remoção de uma final e de uma não final → ausentes, com alerta; desfazer → voltam e o alerta resolve", async () => {
    await cenario(async (amb, primeira) => {
      const entregas = amb.portal.controle.entregas();
      const final = entregas.find(ehFinal)!.codigo_rastreio as string;
      const naoFinal = entregas.find((e) => !ehFinal(e))!.codigo_rastreio as string;
      const m1 = amb.portal.controle.dados.removerEntrega({ codigo: final });
      const m2 = amb.portal.controle.dados.removerEntrega({ codigo: naoFinal });
      await pedirVarredura(amb);
      const r = await esperarVarredura(amb, primeira);
      assert.deepEqual(await ausentes(amb), [final, naoFinal].sort());
      assert.equal(r.candidatas, 2);
      assert.equal(r.ausentes_marcadas, 2);
      assert.equal(r.painel_confere, true, "as ausentes ficam fora da contagem");
      assert.ok(await alertaAberto(amb, `ausente:${final}`));
      assert.ok(amb.log.linhas.some((l) => l.includes(`[reconciliacao] ${naoFinal} ausente no portal (404 do detalhe depois de uma varredura completa)`)));
      assert.deepEqual(await divergencias(amb), [], "I11 com as ausentes marcadas");
      amb.portal.controle.dados.desfazer(m1.id);
      amb.portal.controle.dados.desfazer(m2.id);
      await esperarAte(async () => (await ausentes(amb)).length === 0, 10_000, "voltaram");
      assert.equal(await alertaAberto(amb, `ausente:${final}`), false);
      assert.ok(amb.log.linhas.some((l) => /reapareceu no portal/.test(l)));
      await esperarConvergencia(amb);
    });
  });

  it("entrega criada, vista só pelo incremental (visto_varredura nulo) e removida antes da varredura → ausente", async () => {
    await cenario(async (amb, primeira) => {
      const criada = amb.portal.controle.criarEntrega().codigo_rastreio as string;
      await esperarAte(async () => {
        const [l] = await amb.banco.sql<{ visto_varredura: number | null }[]>`select visto_varredura from entregas where codigo_rastreio = ${criada}`;
        return l !== undefined && l.visto_varredura === null;
      }, 10_000, "vista pelo incremental");
      amb.portal.controle.dados.removerEntrega({ codigo: criada });
      await pedirVarredura(amb);
      await esperarVarredura(amb, primeira);
      assert.deepEqual(await ausentes(amb), [criada]);
    });
  });

  it("lista com total 0 (conta não liberada, efeito vazio): trava, nenhuma ausente, alerta varredura_suspeita; volta e resolve", async () => {
    // Conta consultada raramente: a varredura precisa ver a lista vazia antes de o coletor entrar em espera.
    const coletor = comReconciliacao({ ...RAPIDO, intervalos: { cicloMs: 100, contaMs: 600_000, esperaMs: 200, lockMs: 100, erroBaseMs: 50, erroTetoMs: 200 } });
    await cenario(
      async (amb, primeira) => {
        amb.portal.controle.conta.definir({ liberado: false });
        await pedirVarredura(amb);
        const r = await esperarVarredura(amb, primeira);
        assert.deepEqual(await ausentes(amb), []);
        assert.equal(r.ausentes_marcadas, 0);
        assert.ok(await alertaAberto(amb, "varredura_suspeita"));
        assert.ok(amb.log.linhas.some((l) => /varredura \d+ suspeita: .* \(a lista respondeu total 0\); nenhuma marcada/.test(l)));
        amb.portal.controle.conta.definir({ liberado: true });
        await pedirVarredura(amb);
        const r2 = await esperarVarredura(amb, r.varredura);
        assert.equal(await alertaAberto(amb, "varredura_suspeita"), false);
        assert.equal(r2.painel_confere, true);
      },
      { portal: { efeitoConta: { v2: "vazio" } }, coletor },
    );
  });

  it('404 {"detail": "Not Found"} (rota_inexistente) no detalhe da candidata não marca; o 404 da aplicação depois marca', async () => {
    await cenario(async (amb, primeira) => {
      const alvo = amb.portal.controle.entregas().find(ehFinal)!.codigo_rastreio as string;
      amb.portal.controle.dados.removerEntrega({ codigo: alvo });
      amb.portal.controle.falhas.ativar("rota_inexistente", { alvo: "detalhe" });
      await pedirVarredura(amb);
      await esperarAte(async () => (await estadoVarredura(amb)).varredura_etapa === "candidatas", 45_000, "etapa candidatas");
      // O detalhe DA CANDIDATA foi tentado e falhou: o item foi adiado (proxima_tentativa_em no futuro).
      await esperarAte(async () => {
        const [f] = await amb.banco.sql<{ adiado: boolean }[]>`
          select proxima_tentativa_em > now() as adiado from fila_detalhes where codigo_rastreio = ${alvo}`;
        return f?.adiado === true;
      }, 45_000, "detalhe da candidata tentado");
      assert.deepEqual(await ausentes(amb), [], "rota inexistente não prova ausência");
      assert.equal((await estadoVarredura(amb)).varredura_etapa, "candidatas", "a varredura espera a candidata");
      amb.portal.controle.falhas.desligar("rota_inexistente");
      await esperarVarredura(amb, primeira);
      assert.deepEqual(await ausentes(amb), [alvo]);
    });
  });

  it("404 de um pedido da interface, fora de uma varredura (não é candidata): não marca ausente, só registra (e no máximo antecipa a varredura)", async () => {
    await cenario(async (amb) => {
      const alvo = amb.portal.controle.entregas()[0]!.codigo_rastreio as string;
      amb.portal.controle.dados.removerEntrega({ codigo: alvo });
      // Como a API grava (apps/api): prioridade 0, motivo 'interface'.
      await amb.banco.sql`insert into fila_detalhes (codigo_rastreio, prioridade, motivo) values (${alvo}, 0, 'interface')`;
      await esperarAte(() => amb.log.linhas.some((l) => l.includes(`${alvo}: 404 (entrega não encontrada) no detalhe, fora de uma varredura completa`)), 10_000, "404 registrado");
      assert.deepEqual(await ausentes(amb), []);
    });
  });

  it("mudança silenciosa (sem avanço de atualizado_em): corrigida pela varredura (hash da lista)", async () => {
    await cenario(async (amb, primeira) => {
      const m = amb.portal.controle.dados.mudancaSilenciosa({ campo: "destinatario.nome" });
      assert.deepEqual(await divergencias(amb), [`${m.codigo}: campos do contrato diferentes`, `${m.codigo}: colunas tipadas diferentes`]);
      const detalhes = amb.portal.controle.estado().requisicoes.detalhe ?? 0;
      await pedirVarredura(amb);
      const r = await esperarVarredura(amb, primeira);
      await esperarFilaVazia(amb);
      assert.equal(r.divergencias, 1);
      assert.deepEqual(await divergencias(amb), []);
      assert.ok(amb.log.linhas.some((l) => l.includes(`[reconciliacao] ${m.codigo}: campos diferentes na lista (hash); corrigida`)));
      assert.equal((amb.portal.controle.estado().requisicoes.detalhe ?? 0) - detalhes, r.nao_finais_releitura, "sem detalhe para a correção");
    });
  });

  it("campo novo no portal: a varredura não pede nenhum detalhe além da releitura das não finais", async () => {
    await cenario(async (amb, primeira) => {
      amb.portal.controle.falhas.ativar("campo_novo", { nome: "prioridade" });
      const detalhes = amb.portal.controle.estado().requisicoes.detalhe ?? 0;
      await pedirVarredura(amb);
      const r = await esperarVarredura(amb, primeira);
      await esperarFilaVazia(amb);
      assert.equal(r.divergencias, 0);
      assert.equal((amb.portal.controle.estado().requisicoes.detalhe ?? 0) - detalhes, r.nao_finais_releitura);
      const [{ n }] = await amb.banco.sql<{ n: number }[]>`select count(*) as n from entregas where bruto ? 'prioridade'`;
      assert.ok(n > 100, "o campo novo foi para o bruto");
    });
  });

  it("ocorrência inserida no meio do histórico: a releitura das não finais pega, sem historico_reescrito; numa final é a limitação documentada", async () => {
    await cenario(async (amb, primeira) => {
      const entregas = amb.portal.controle.entregas();
      const naoFinal = entregas.find((e) => !ehFinal(e) && (e.ocorrencias as unknown[]).length >= 2)!.codigo_rastreio as string;
      const final = entregas.find((e) => ehFinal(e) && (e.ocorrencias as unknown[]).length >= 3)!.codigo_rastreio as string;
      amb.portal.controle.dados.ocorrenciaNoMeio({ codigo: naoFinal });
      amb.portal.controle.dados.ocorrenciaNoMeio({ codigo: final });
      await pedirVarredura(amb);
      await esperarVarredura(amb, primeira);
      await esperarFilaVazia(amb);
      const d = await divergencias(amb);
      assert.ok(!d.some((x) => x.startsWith(naoFinal)), `a não final convergiu: ${d.join(" | ")}`);
      assert.ok(d.some((x) => x.startsWith(`${final}: histórico diferente`)), "a final não é relida (limitação documentada)");
      assert.equal(await alertaAberto(amb, `historico_reescrito:${naoFinal}`), false, "inserção no meio não é reescrita");
    });
  });

  it("contagem diferente do painel: uma varredura só registra; a mesma em duas seguidas alerta; igualdade resolve", async () => {
    await cenario(async (amb, primeira) => {
      amb.portal.controle.falhas.ativar("painel_divergente", { status: "entregue", delta: 1 });
      await pedirVarredura(amb);
      const r1 = await esperarVarredura(amb, primeira);
      assert.equal(r1.painel_confere, false);
      assert.equal(await alertaAberto(amb, "contagem_divergente"), false, "uma varredura não basta");
      assert.ok(amb.log.linhas.some((l) => /contagem diferente do painel: entregue .* × .*; confere de novo/.test(l)));
      await pedirVarredura(amb);
      const r2 = await esperarVarredura(amb, r1.varredura);
      assert.equal(r2.painel_confere, false);
      assert.ok(await alertaAberto(amb, "contagem_divergente"));
      assert.ok(amb.log.linhas.some((l) => /contagem diferente do painel pela 2ª varredura seguida: entregue/.test(l)));
      const [e] = await amb.banco.sql<{ painel_por_status: Record<string, number>; contagem_divergente_ciclos: number }[]>`
        select painel_por_status, contagem_divergente_ciclos from estado_coletor`;
      assert.equal(e!.contagem_divergente_ciclos, 2);
      assert.equal(e!.painel_por_status.entregue, (amb.portal.controle.estado().porStatus.entregue ?? 0) + 1);
      // A divergência muda: o alerta aberto (que descrevia a anterior) é resolvido; ciclos volta a 1.
      amb.portal.controle.falhas.ativar("painel_divergente", { status: "entregue", delta: 2 });
      await pedirVarredura(amb);
      const r3 = await esperarVarredura(amb, r2.varredura);
      assert.equal(r3.painel_confere, false);
      assert.equal(await alertaAberto(amb, "contagem_divergente"), false, "divergência nova: alerta anterior resolvido");
      assert.ok(amb.log.linhas.some((l) => /a divergência mudou: alerta anterior resolvido/.test(l)));
      const [e3] = await amb.banco.sql<{ contagem_divergente_ciclos: number }[]>`select contagem_divergente_ciclos from estado_coletor`;
      assert.equal(e3!.contagem_divergente_ciclos, 1);
      amb.portal.controle.falhas.desligar("painel_divergente");
      await pedirVarredura(amb);
      const r4 = await esperarVarredura(amb, r3.varredura);
      assert.equal(r4.painel_confere, true);
      assert.equal(await alertaAberto(amb, "contagem_divergente"), false);
    });
  });

  it("painel com falha persistente: uma tentativa só; a varredura conclui com painel_confere = null", async () => {
    await cenario(async (amb, primeira) => {
      amb.portal.controle.falhas.ativar("erro_500", { alvo: "painel", probabilidade: 1 });
      const antes = amb.portal.controle.estado().requisicoes.painel ?? 0;
      await pedirVarredura(amb);
      const r = await esperarVarredura(amb, primeira);
      assert.equal(r.painel_confere, null);
      assert.ok(amb.log.linhas.some((l) => /painel não lido .*; a varredura conclui sem a conferência/.test(l)));
      await new Promise((ok) => setTimeout(ok, 1_000)); // vários ciclos do incremental depois
      const pedidos = (amb.portal.controle.estado().requisicoes.painel ?? 0) - antes;
      assert.ok(pedidos >= 1 && pedidos <= 4, `uma chamada (com as retentativas do cliente): ${pedidos} requisições`);
      assert.equal((await estadoVarredura(amb)).varredura_etapa, null);
    });
  });

  it("detalhe sempre pendente esgota (em vez de repetir a cada 5 s) e não bloqueia a reconciliação", async () => {
    await cenario(
      async (amb, primeira) => {
        const alvo = amb.portal.controle.entregas().find(ehFinal)!.codigo_rastreio as string;
        // O guardado fica 1 h à frente do portal: o detalhe nunca confirma (regressão não confirmada).
        await amb.banco.sql`update entregas set atualizado_em = atualizado_em + interval '1 hour' where codigo_rastreio = ${alvo}`;
        await amb.banco.sql`insert into fila_detalhes (codigo_rastreio, prioridade, motivo) values (${alvo}, 2, 'carga')`;
        await esperarAte(() => amb.log.linhas.some((l) => l.includes(`${alvo}: o detalhe continua sem confirmar a lista`)), 15_000, "esgotado");
        const [f] = await amb.banco.sql<{ estado: string; tentativas: number }[]>`select estado, tentativas from fila_detalhes where codigo_rastreio = ${alvo}`;
        assert.deepEqual({ ...f }, { estado: "esgotada", tentativas: 6 });
        // Com o item esgotado, a carga (fila 2–3) não segura mais a reconciliação.
        await pedirVarredura(amb);
        await esperarVarredura(amb, primeira);
      },
      { coletor: comReconciliacao(RAPIDO, { pendenteMs: 50 }) },
    );
  });

  it("404 em HTML no detalhe da candidata (proxy): falha comum, não marca ausente; o 404 da aplicação depois marca", async () => {
    let html404 = "";
    const amb = await criarAmbiente({ totalGeradas: 150 });
    const proxy = await proxyPara(amb.portal.url, (caminho) => (html404 && caminho.endsWith(`/v2/entregas/${html404}`) ? "<html><body>404 Not Found</body></html>" : null));
    const c = rodarColetor(amb, { ...comReconciliacao(), config: configDe(amb.portal, { portalUrl: proxy.url }) });
    try {
      await esperarConvergencia(amb);
      const primeira = (await esperarVarredura(amb, 0)).varredura;
      await esperarFilaVazia(amb);
      const alvo = amb.portal.controle.entregas().find(ehFinal)!.codigo_rastreio as string;
      amb.portal.controle.dados.removerEntrega({ codigo: alvo });
      html404 = alvo;
      await pedirVarredura(amb);
      const r = await esperarVarredura(amb, primeira, 90_000);
      const [f] = await amb.banco.sql<{ estado: string; ultimo_erro: string }[]>`select estado, ultimo_erro from fila_detalhes where codigo_rastreio = ${alvo}`;
      assert.equal(f!.estado, "esgotada", "404 em HTML conta como falha do item");
      assert.match(f!.ultimo_erro, /404/);
      assert.equal(r.candidatas, 1);
      assert.equal(r.ausentes_marcadas, 0);
      assert.deepEqual(await ausentes(amb), []);
      html404 = "";
      await pedirVarredura(amb);
      await esperarVarredura(amb, r.varredura, 90_000);
      assert.deepEqual(await ausentes(amb), [alvo], "a candidata reabre a esgotada e o 404 da aplicação marca");
    } catch (e) {
      console.log(amb.log.linhas.filter((l) => !/\[(detalhes\] \d|limite\])/.test(l)).slice(-40).join("\n"));
      throw e;
    } finally {
      try { await c.parar(); } finally { try { await proxy.fechar(); } finally { await amb.fechar(); } }
    }
  });
});

/**
 * Proxy HTTP mínimo para o portal falso: repassa tudo, exceto quando `html404(caminho)` devolve um
 * corpo; aí responde 404 em HTML (o que um proxy ou balanceador poderia mandar).
 */
async function proxyPara(alvo: string, html404: (caminho: string) => string | null): Promise<{ url: string; fechar(): Promise<void> }> {
  const servidor = createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on("data", (b: Buffer) => partes.push(b));
    req.on("end", async () => {
      const html = html404(req.url ?? "");
      if (html) {
        res.writeHead(404, { "Content-Type": "text/html" });
        res.end(html);
        return;
      }
      try {
        const cabecalhos = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && k !== "host" && k !== "content-length") cabecalhos.set(k, v);
        const corpo = partes.length > 0 ? Buffer.concat(partes) : undefined;
        const r = await fetch(alvo + (req.url ?? ""), { method: req.method, headers: cabecalhos, body: corpo });
        const saida: Record<string, string | string[]> = {};
        r.headers.forEach((v, k) => {
          if (!["content-length", "content-encoding", "transfer-encoding", "connection", "set-cookie"].includes(k)) saida[k] = v;
        });
        const cookies = r.headers.getSetCookie();
        if (cookies.length > 0) saida["set-cookie"] = cookies;
        res.writeHead(r.status, saida);
        res.end(Buffer.from(await r.arrayBuffer()));
      } catch {
        res.destroy();
      }
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", () => ok()));
  const porta = (servidor.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${porta}`,
    fechar: () => new Promise<void>((ok) => {
      servidor.close(() => ok());
      servidor.closeAllConnections();
    }),
  };
}
