/**
 * Cliente HTTP e limitador contra o portal falso: ritmo pelos cabeçalhos, 429 (com e sem
 * Retry-After, e sem cabeçalho nenhum), 5xx intermitente, 503 em HTML, JSON truncado,
 * saúde das rotas e contadores.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ErroPortal } from "../src/erros.ts";
import { espera429, extrairCookie, MAX_RETRY_AFTER_MS } from "../src/http.ts";
import { Limitador, segundosAteReset } from "../src/limitador.ts";
import { criarLogMemoria } from "../src/log.ts";
import { criarAmbiente, PULAR, servidorStub, type Ambiente, type Pecas } from "./apoio.ts";

const LISTA = "/v2/entregas?por_pagina=5";

async function saude(amb: Ambiente, rota: string) {
  const [l] = await amb.banco.sql<{ estado: string; falhas_consecutivas: number; ultimo_erro: string | null; latencia_ms: number | null }[]>`
    select estado, falhas_consecutivas, ultimo_erro, latencia_ms from saude_rotas where rota = ${rota}`;
  return l!;
}

async function contadores(amb: Ambiente, p: Pecas): Promise<Record<string, number>> {
  await p.telemetria.descarregar();
  const [l] = await amb.banco.sql<{ contadores: Record<string, number> }[]>`select contadores from estado_coletor where id = 1`;
  return l!.contadores;
}

const lista = (p: Pecas) => p.portal.obter("lista", LISTA);

describe("unidades sem rede", () => {
  it("extrairCookie lê rc_rt e Max-Age; ignora cookie vazio (logout) e outros nomes", () => {
    assert.deepEqual(extrairCookie(["outro=1; Path=/", "rc_rt=abc=def; HttpOnly; Path=/api/_/auth; Max-Age=28800"]), { valor: "abc=def", maxAgeS: 28800 });
    assert.equal(extrairCookie(["rc_rt=; Max-Age=0"]), null);
    assert.deepEqual(extrairCookie(["rc_rt=x"]), { valor: "x", maxAgeS: null });
  });

  it("espera429: Retry-After > X-RateLimit-Reset > backoff", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    const a = espera429(h({ "retry-after": "3", "x-ratelimit-reset": "1" }), 1, 1000);
    assert.equal(a.fonte, "Retry-After");
    assert.ok(a.ms >= 3000 && a.ms <= 3250);
    const b = espera429(h({ "x-ratelimit-reset": "2" }), 1, 1000);
    assert.equal(b.fonte, "X-RateLimit-Reset");
    assert.ok(b.ms >= 2000 && b.ms <= 2250);
    const c = espera429(h({}), 3, 1000);
    assert.match(c.fonte, /^backoff/);
    assert.ok(c.ms >= 2000 && c.ms <= 4000, String(c.ms)); // 3ª: 4 s com jitter (metade fixa)
  });

  it("tetos: Retry-After 1 h, X-RateLimit-Reset 60 s, ritmo 10 req/s", () => {
    const a = espera429(new Headers({ "retry-after": "7200" }), 1, 1000);
    assert.equal(a.limitado, true);
    assert.ok(a.ms <= MAX_RETRY_AFTER_MS + 250 && a.ms >= MAX_RETRY_AFTER_MS);
    assert.equal(segundosAteReset("86400"), 60);
    const l = new Limitador(criarLogMemoria());
    l.observar(new Headers({ "x-ratelimit-limit": "1000", "x-ratelimit-remaining": "999", "x-ratelimit-reset": "1" }));
    assert.equal(l.ritmo, 10, "teto absoluto, mesmo com 500 req/s permitidas pela metade do limite");
  });

  it("limitador: ritmo = 50% do limite lido; muda quando o limite muda; pausa com Remaining baixo", () => {
    const l = new Limitador(criarLogMemoria(), { ritmoInicial: 2 });
    assert.equal(l.intervaloMs, 500);
    l.observar(new Headers({ "x-ratelimit-limit": "40", "x-ratelimit-remaining": "39", "x-ratelimit-reset": "2" }));
    assert.equal(l.ritmo, 10); // 0,5 × 40 / 2 s
    l.observar(new Headers({ "x-ratelimit-limit": "20", "x-ratelimit-remaining": "19", "x-ratelimit-reset": "1" }));
    assert.equal(l.ritmo, 5); // limite caiu: 0,5 × 20 / 2 s (a janela estimada continua a maior vista)
    const log = criarLogMemoria();
    const l2 = new Limitador(log);
    l2.observar(new Headers({ "x-ratelimit-limit": "40", "x-ratelimit-remaining": "2", "x-ratelimit-reset": "2" }));
    assert.ok(log.linhas.some((x) => /restam 2 de 40 na cota: pausa/.test(x)), log.linhas.join("\n"));
  });
});

describe("cliente HTTP contra o portal falso", { skip: PULAR }, () => {
  it("respeita o limite lido dos cabeçalhos (nenhum 429) e se ajusta quando ele muda", async () => {
    const amb = await criarAmbiente({ limiteRequisicoes: { max: 10, janelaMs: 1000 } });
    try {
      const p = amb.montar();
      await p.sessao.token();
      const inicio = Date.now();
      for (let i = 0; i < 12; i++) await lista(p);
      const decorrido = Date.now() - inicio;
      assert.equal(p.limitador.limite, 10);
      assert.equal(p.limitador.intervaloMs, 200); // 50% de 10 por 1 s = 5 req/s
      assert.ok(decorrido >= 10 * 200, `12 requisições a 5/s levam ≥ 2 s (levaram ${decorrido} ms)`);
      // O portal muda o limite: o próximo cabeçalho já reduz o ritmo.
      amb.portal.controle.configurar({ limiteRequisicoes: { max: 4, janelaMs: 1000 } });
      for (let i = 0; i < 4; i++) await lista(p);
      assert.equal(p.limitador.limite, 4);
      assert.equal(p.limitador.intervaloMs, 500);
      const c = await contadores(amb, p);
      assert.equal(c.erros_429 ?? 0, 0, "nenhum 429");
      assert.ok(amb.log.linhas.some((l) => /cota de 4 requisições, ~1 s para recompor: ritmo ajustado para 2,0 req\/s/.test(l)));
    } finally {
      await amb.fechar();
    }
  });

  it("429 com Retry-After: espera o que o portal pediu e repete", async () => {
    const amb = await criarAmbiente({ retryAfter: true });
    try {
      const p = amb.montar();
      await p.sessao.token();
      amb.portal.controle.falhas.ativar("erro_429", { alvo: "lista", requisicoes: 2 });
      const inicio = Date.now();
      const corpo = (await lista(p)) as { itens: unknown[] };
      assert.equal(corpo.itens.length, 5);
      assert.ok(Date.now() - inicio >= 1000, "esperou pelo menos 1 s (Retry-After mínimo do falso)");
      const esperas = amb.log.linhas.filter((l) => /429 em lista: aguardando .* \(Retry-After\)/.test(l));
      assert.equal(esperas.length, 2, amb.log.linhas.join("\n"));
      assert.equal((await contadores(amb, p)).erros_429, 2);
      assert.equal((await saude(amb, "lista")).estado, "ok", "voltou a ok depois do sucesso");
    } finally {
      await amb.fechar();
    }
  });

  it("429 sem Retry-After: usa X-RateLimit-Reset", async () => {
    const amb = await criarAmbiente({ retryAfter: false });
    try {
      const p = amb.montar();
      await p.sessao.token();
      amb.portal.controle.falhas.ativar("erro_429", { alvo: "lista", requisicoes: 1 });
      await lista(p);
      assert.ok(amb.log.linhas.some((l) => /429 em lista: aguardando .* \(X-RateLimit-Reset\)/.test(l)), amb.log.linhas.join("\n"));
    } finally {
      await amb.fechar();
    }
  });

  it("429 sem cabeçalho nenhum (rota fora de /v2): backoff exponencial com jitter", async () => {
    const amb = await criarAmbiente({ retryAfter: false });
    try {
      const p = amb.montar();
      await p.sessao.token();
      amb.portal.controle.falhas.ativar("erro_429", { alvo: "conta", requisicoes: 2 });
      const conta = await p.portal.estadoConta();
      assert.equal(conta.liberado, true);
      const esperas = amb.log.linhas.filter((l) => /429 em conta: aguardando .* \(backoff/.test(l));
      assert.equal(esperas.length, 2, amb.log.linhas.join("\n"));
      assert.equal((await saude(amb, "conta")).estado, "ok");
    } finally {
      await amb.fechar();
    }
  });

  it("5xx intermitente: repete com backoff e se recupera; esgotado, vira ErroPortal e a rota fica falhando", async () => {
    const amb = await criarAmbiente();
    try {
      const p = amb.montar({ http: { tentativas: 3 } });
      await p.sessao.token();
      amb.portal.controle.falhas.ativar("erro_500", { alvo: "lista", probabilidade: 1, requisicoes: 2 });
      await lista(p);
      assert.equal((await saude(amb, "lista")).falhas_consecutivas, 0);
      assert.equal((await contadores(amb, p)).erros_http_5xx, 2);

      amb.portal.controle.falhas.ativar("erro_500", { alvo: "lista", probabilidade: 1 });
      await assert.rejects(lista(p), (e: unknown) => e instanceof ErroPortal && e.tipo === "http_5xx" && e.status === 500);
      const s = await saude(amb, "lista");
      assert.equal(s.estado, "falhando");
      assert.equal(s.falhas_consecutivas, 3);
      assert.match(s.ultimo_erro ?? "", /500 erro_interno/);
      assert.ok(amb.log.linhas.some((l) => /\[saude\] lista: ok → falhando/.test(l)));

      amb.portal.controle.falhas.desligar("erro_500");
      await lista(p);
      assert.equal((await saude(amb, "lista")).estado, "ok");
      assert.ok(amb.log.linhas.some((l) => /\[saude\] lista: falhando → ok/.test(l)));
    } finally {
      await amb.fechar();
    }
  });

  it("503 em HTML (manutenção): tratado sem exigir JSON; repete e se recupera, ou falha como 'manutencao'", async () => {
    const amb = await criarAmbiente();
    try {
      const p = amb.montar({ http: { tentativas: 3 } });
      await p.sessao.token();
      amb.portal.controle.falhas.ativar("manutencao_503", { alvo: "lista", requisicoes: 1 });
      await lista(p);
      assert.ok(amb.log.linhas.some((l) => /503 em HTML \(manutenção\) em lista: nova tentativa/.test(l)));

      amb.portal.controle.falhas.ativar("manutencao_503", { alvo: "conta" });
      await assert.rejects(p.portal.estadoConta(), (e: unknown) => e instanceof ErroPortal && e.tipo === "manutencao");
      assert.equal((await saude(amb, "conta")).estado, "falhando");
      assert.equal((await contadores(amb, p)).erros_manutencao, 4);
    } finally {
      await amb.fechar();
    }
  });

  it("JSON truncado (corpo cortado ou conexão derrubada): erro de rota, repete, nunca derruba", async () => {
    const amb = await criarAmbiente();
    try {
      const p = amb.montar({ http: { tentativas: 3 } });
      await p.sessao.token();
      amb.portal.controle.falhas.ativar("json_truncado", { alvo: "lista", requisicoes: 1 });
      await lista(p);
      amb.portal.controle.falhas.ativar("json_truncado", { alvo: "lista", requisicoes: 1, modo: "conexao" });
      await lista(p);
      const c = await contadores(amb, p);
      assert.equal(c.erros_json_invalido, 1);
      assert.equal(c.erros_rede, 1);
      amb.portal.controle.falhas.ativar("json_truncado", { alvo: "lista" });
      await assert.rejects(lista(p), (e: unknown) => e instanceof ErroPortal && e.tipo === "json_invalido");
    } finally {
      await amb.fechar();
    }
  });

  it("identifica-se com X-RC-Client e User-Agent próprio (cabeçalhos conferidos no servidor); nada de segredo no log", async () => {
    const amb = await criarAmbiente();
    const stub = await servidorStub(() => ({ status: 200, corpo: { itens: [], pagina: 1, por_pagina: 5, total: 0, total_paginas: 0 } }));
    try {
      const p = amb.montar({ baseUrl: stub.url });
      await p.cliente.requisitar({ rota: "lista", metodo: "GET", caminho: "/v2/entregas?pagina=1", token: "tok-123" });
      const [pedido] = stub.pedidos;
      assert.equal(pedido!.caminho, "/api/_/v2/entregas?pagina=1");
      assert.equal(pedido!.cabecalhos["x-rc-client"], "portal-web/3.4.1");
      assert.equal(pedido!.cabecalhos["user-agent"], "rotacerta-sync/0.1");
      assert.equal(pedido!.cabecalhos.authorization, "Bearer tok-123");

      // Contra o falso: nenhum segredo (token, cookie, senha, envio_link) chega ao log.
      const q = amb.montar();
      const token = await q.sessao.token();
      await q.portal.estadoConta();
      const [s] = await amb.banco.sql<{ cookie_rt: string }[]>`select cookie_rt from sessao_portal`;
      const todo = amb.log.linhas.join("\n");
      for (const segredo of [token, s!.cookie_rt, "demo123", "envio-demo"]) assert.ok(!todo.includes(segredo), "segredo no log");
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });

  it("a pausa do 429 vale para a requisição seguinte, mesmo concorrente (aplicada antes de liberar a fila)", async () => {
    const amb = await criarAmbiente();
    let primeira = true;
    const chegadas: number[] = [];
    const stub = await servidorStub(() => {
      chegadas.push(Date.now());
      if (primeira) {
        primeira = false;
        return { status: 429, corpo: { erro: "limite_requisicoes" }, cabecalhos: { "Retry-After": "1" } };
      }
      return { status: 200, corpo: {} };
    });
    try {
      const p = amb.montar({ baseUrl: stub.url });
      const pedir = () => p.cliente.requisitar({ rota: "lista", metodo: "GET", caminho: "/v2/entregas" });
      await Promise.all([pedir(), pedir()]);
      assert.equal(chegadas.length, 3);
      assert.ok(chegadas[1]! - chegadas[0]! >= 950, `a 2ª requisição esperou a pausa (${chegadas[1]! - chegadas[0]!} ms)`);
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });

  it("saúde: 401 e 403 não contam como ok; 3xx conta como falha", async () => {
    const amb = await criarAmbiente();
    const respostas = [{ status: 401, corpo: { erro: "token_expirado" } }, { status: 302, corpo: "" }];
    const stub = await servidorStub(() => respostas.shift() ?? { status: 200, corpo: {} });
    try {
      const p = amb.montar({ baseUrl: stub.url });
      await p.cliente.requisitar({ rota: "detalhe", metodo: "GET", caminho: "/v2/entregas/X" });
      assert.equal((await saude(amb, "detalhe")).estado, "desconhecido", "401 não mexe na saúde");
      await p.cliente.requisitar({ rota: "detalhe", metodo: "GET", caminho: "/v2/entregas/X" });
      assert.equal((await saude(amb, "detalhe")).estado, "falhando", "3xx é falha");
      await p.cliente.requisitar({ rota: "detalhe", metodo: "GET", caminho: "/v2/entregas/X" });
      assert.equal((await saude(amb, "detalhe")).estado, "ok");
    } finally {
      await stub.fechar();
      await amb.fechar();
    }
  });
});
