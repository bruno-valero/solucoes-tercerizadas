/** Cada falha injetável tem efeito observável e pode ser desligada (via `controle` e via `/_controle`). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EntregaDetalhe, ListaEntregas } from "@rotacerta/contratos";
import { ehFinal, PROTOCOLO_MANUAL, subir, violacoes } from "../apoio/ajuda.ts";

const c = await subir({ ...PROTOCOLO_MANUAL, totalGeradas: 200 });
const ctl = c.portal.controle;
const sessao = await c.entrar();
let token = sessao.token;
const LISTA = "/api/_/v2/entregas?por_pagina=5";
const lista = () => c.get(LISTA, token);

/** Mantém o token vivo entre testes que avançam o relógio. */
async function renovar() {
  token = (await c.entrar()).token;
}

describe("respostas de erro", () => {
  it("erro_429: 429 forçado por N requisições; depois volta ao normal", async () => {
    ctl.falhas.ativar("erro_429", { requisicoes: 2 });
    for (let i = 0; i < 2; i++) {
      const r = await lista();
      assert.equal(r.status, 429);
      assert.match(r.corpo.mensagem, /^Muitas consultas em sequência/);
    }
    assert.equal((await lista()).status, 200);
    assert.deepEqual(ctl.falhas.estado(), [], "esgotou sozinha");
  });

  it("erro_429: vale até ser desligada", async () => {
    ctl.falhas.ativar("erro_429");
    for (let i = 0; i < 5; i++) assert.equal((await lista()).status, 429);
    assert.equal(ctl.falhas.desligar("erro_429"), true);
    assert.equal((await lista()).status, 200);
  });

  it("manutencao_503: HTML, sem JSON, em qualquer rota; desligada, volta", async () => {
    ctl.falhas.ativar("manutencao_503");
    for (const [metodo, caminho] of [["GET", LISTA], ["GET", "/api/_/conta/estado"], ["POST", "/api/_/auth/sessao"]] as const) {
      const r = await c.pedir(metodo, caminho, { token, ...(metodo === "POST" ? { corpo: { login: "demo", senha: "demo123" } } : {}) });
      assert.equal(r.status, 503, caminho);
      assert.match(r.headers.get("content-type") ?? "", /^text\/html/);
      assert.match(r.texto, /<html/i);
    }
    ctl.falhas.desligar("manutencao_503");
    assert.equal((await lista()).status, 200);
  });

  it("erro_500: erro_interno intermitente (sorteado com a semente), mantendo os cabeçalhos de limite", async () => {
    ctl.falhas.ativar("erro_500"); // probabilidade padrão 0,5
    const status: number[] = [];
    for (let i = 0; i < 40; i++) {
      const r = await lista();
      status.push(r.status);
      if (r.status === 500) {
        assert.deepEqual(r.corpo, { erro: "erro_interno", mensagem: "Erro interno do servidor." });
        assert.notEqual(r.headers.get("x-ratelimit-limit"), null);
      }
    }
    assert.ok(status.includes(500) && status.includes(200), "precisa ser intermitente");
    ctl.falhas.desligar("erro_500");
    for (let i = 0; i < 10; i++) assert.equal((await lista()).status, 200);
  });

  it("erro_500 com probabilidade 1 falha sempre; com `requisicoes` para sozinho", async () => {
    ctl.falhas.ativar("erro_500", { probabilidade: 1, requisicoes: 3 });
    assert.deepEqual([await lista(), await lista(), await lista(), await lista()].map((r) => r.status), [500, 500, 500, 200]);
  });

  it("json_truncado: corpo cortado (JSON inválido) ou conexão derrubada", async () => {
    ctl.falhas.ativar("json_truncado");
    const r = await lista();
    assert.equal(r.status, 200);
    assert.throws(() => JSON.parse(r.texto), SyntaxError);
    ctl.falhas.ativar("json_truncado", { modo: "conexao" });
    await assert.rejects(() => lista());
    ctl.falhas.desligar("json_truncado");
    assert.equal((await lista()).status, 200);
  });

  it("latencia: atrasa as respostas até ser desligada", async () => {
    ctl.falhas.ativar("latencia", { ms: 250 });
    const t0 = Date.now();
    await lista();
    assert.ok(Date.now() - t0 >= 240, "esperava ao menos 250 ms");
    ctl.falhas.desligar("latencia");
    const t1 = Date.now();
    await lista();
    assert.ok(Date.now() - t1 < 200);
  });

  it("a falha pode valer por uma duração (relógio do protocolo)", async () => {
    ctl.falhas.ativar("erro_429", { duracaoMs: 60_000, alvo: "v2" });
    assert.equal((await lista()).status, 429);
    ctl.avancar(59_000);
    await renovar();
    assert.equal((await lista()).status, 429);
    ctl.avancar(1000);
    await renovar();
    assert.equal((await lista()).status, 200);
  });
});

describe("falhas por rota", () => {
  it("só a lista", async () => {
    ctl.falhas.ativar("erro_500", { alvo: "lista", probabilidade: 1 });
    const codigo = (ctl.entregas() as any[])[0].codigo_rastreio;
    assert.equal((await lista()).status, 500);
    assert.equal((await c.get(`/api/_/v2/entregas/${codigo}`, token)).status, 200);
    assert.equal((await c.get("/api/_/v2/painel/resumo", token)).status, 200);
    ctl.falhas.desligarTodas();
  });

  it("só o detalhe", async () => {
    ctl.falhas.ativar("erro_500", { alvo: "detalhe", probabilidade: 1 });
    const codigo = (ctl.entregas() as any[])[0].codigo_rastreio;
    assert.equal((await c.get(`/api/_/v2/entregas/${codigo}`, token)).status, 500);
    assert.equal((await lista()).status, 200);
    ctl.falhas.desligarTodas();
  });

  it("só o login", async () => {
    ctl.falhas.ativar("erro_500", { alvo: "login", probabilidade: 1 });
    const login = await c.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(login.status, 500);
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie: sessao.cookie })).status, 200, "renovar segue funcionando");
    assert.equal((await lista()).status, 200);
    ctl.falhas.desligarTodas();
  });

  it("grupos: v2 afeta painel, lista e detalhe, mas não a conta", async () => {
    ctl.falhas.ativar("erro_429", { alvo: "v2" });
    assert.equal((await lista()).status, 429);
    assert.equal((await c.get("/api/_/v2/painel/resumo", token)).status, 429);
    assert.equal((await c.get("/api/_/conta/estado", token)).status, 200);
    ctl.falhas.desligarTodas();
  });

  it("429 forçado no login responde limite_excedido", async () => {
    ctl.falhas.ativar("erro_429", { alvo: "login" });
    const r = await c.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(r.corpo.erro, "limite_excedido");
    ctl.falhas.desligarTodas();
  });
});

describe("mudanças nos dados", () => {
  it("campo_novo: campo desconhecido nas entregas (lista e detalhe) e os schemas o descartam", async () => {
    ctl.falhas.ativar("campo_novo", { nome: "janela_entrega", valor: "manha" });
    const r = await lista();
    assert.ok(r.corpo.itens.every((i: any) => i.janela_entrega === "manha"));
    const d = await c.get(`/api/_/v2/entregas/${r.corpo.itens[0].codigo_rastreio}`, token);
    assert.equal(d.corpo.janela_entrega, "manha");
    assert.ok(!("janela_entrega" in ListaEntregas.parse(r.corpo).itens[0]!), "schema tolerante descarta o campo novo");
    assert.ok(!("janela_entrega" in EntregaDetalhe.parse(d.corpo)));
    ctl.falhas.desligar("campo_novo");
    assert.ok(!("janela_entrega" in (await lista()).corpo.itens[0]));
  });

  it("campo_novo sem valor varia por entrega e tem nome padrão", async () => {
    ctl.falhas.ativar("campo_novo");
    const valores = new Set((await c.get("/api/_/v2/entregas?por_pagina=50", token)).corpo.itens.map((i: any) => i.prioridade));
    assert.ok(valores.size > 1);
    ctl.falhas.desligar("campo_novo");
  });

  it("status_novo: status e tipo de ocorrência fora da máquina de estados; desfazer restaura", async () => {
    const m = ctl.dados.statusNovo();
    const e = ctl.entrega(m.codigo) as any;
    assert.equal(e.status, "aguardando_retirada");
    assert.equal(e.ocorrencias.at(-1).tipo, "disponivel_para_retirada");
    assert.ok(violacoes(e).some((v) => v.startsWith("I5")), "quebra a I5");
    ListaEntregas.parse((await lista()).corpo); // o schema tolera status novo
    ctl.avancar(3_600_000);
    assert.equal((ctl.entrega(m.codigo) as any).status, "aguardando_retirada", "fica parada nesse status");
    ctl.dados.desfazer(m.id);
    assert.notEqual((ctl.entrega(m.codigo) as any).status, "aguardando_retirada");
  });

  it("remover_entrega: some da lista, o detalhe vira 404 e o total cai; desfazer devolve", async () => {
    await renovar();
    const total = (await lista()).corpo.total;
    const m = ctl.dados.removerEntrega();
    assert.equal((await lista()).corpo.total, total - 1);
    const d = await c.get(`/api/_/v2/entregas/${m.codigo}`, token);
    assert.equal(d.status, 404);
    assert.equal(d.corpo.erro, "nao_encontrado");
    ctl.dados.desfazer(m.id);
    assert.equal((await lista()).corpo.total, total);
    assert.equal((await c.get(`/api/_/v2/entregas/${m.codigo}`, token)).status, 200);
  });

  /** Uma entrega ainda em andamento (as mutações de ocorrência preferem estas). */
  const emAndamento = () => (ctl.entregas() as any[]).find((e) => !ehFinal(e.status));
  const incremental = async (desde: string, codigo: string) =>
    (await c.get(`/api/_/v2/entregas?busca=${codigo}&atualizado_desde=${encodeURIComponent(desde)}`, token)).corpo.total;

  it("ocorrencia_retroativa (padrão, respeita a I4): atualizado_em = ocorrido_em, ABAIXO da marca do incremental", async () => {
    await renovar();
    const alvo = emAndamento();
    assert.equal(await incremental(alvo.atualizado_em, alvo.codigo_rastreio), 1);
    const m = ctl.dados.ocorrenciaRetroativa({ codigo: alvo.codigo_rastreio });
    const e = ctl.entrega(m.codigo) as any;
    const [penultima, ultima] = e.ocorrencias.slice(-2);
    assert.ok(Date.parse(ultima.ocorrido_em) < Date.parse(penultima.ocorrido_em), "data retroativa");
    assert.equal(e.atualizado_em, ultima.ocorrido_em, "I4: atualizado_em = ocorrido_em da última");
    assert.ok(Date.parse(e.atualizado_em) < Date.parse(alvo.atualizado_em), "atualizado_em regrediu");
    const v = violacoes(e);
    assert.ok(v.some((x) => x.startsWith("I3")), "quebra a I3 (ordem cronológica)");
    assert.ok(!v.some((x) => x.startsWith("I4")), "mas não a I4");
    // Invisível ao incremental que já passou da marca anterior: é o caso que a margem e a reconciliação cobrem.
    assert.equal(await incremental(alvo.atualizado_em, alvo.codigo_rastreio), 0);
    ctl.dados.desfazer(m.id);
  });

  it("ocorrencia_retroativa, variante `agora`: atualizado_em = agora (visível ao incremental, mas quebra a I4)", async () => {
    const alvo = emAndamento();
    const m = ctl.dados.ocorrenciaRetroativa({ codigo: alvo.codigo_rastreio, variante: "agora" });
    const e = ctl.entrega(m.codigo) as any;
    assert.equal(e.atualizado_em, ctl.estado().agoraSimulada, "atualizado_em = agora");
    assert.ok(violacoes(e).some((v) => v.startsWith("I4")));
    assert.equal(await incremental(alvo.atualizado_em, alvo.codigo_rastreio), 1);
    ctl.dados.desfazer(m.id);
  });

  it("ocorrencia_futura (padrão, respeita a I4): atualizado_em no futuro; o Date do portal fica atrás dele", async () => {
    await renovar();
    const alvo = emAndamento();
    const m = ctl.dados.ocorrenciaFutura({ codigo: alvo.codigo_rastreio, futuroMs: 2 * 3_600_000 });
    const e = ctl.entrega(m.codigo) as any;
    const agora = Date.parse(ctl.estado().agoraSimulada);
    assert.equal(Date.parse(e.ocorrencias.at(-1).ocorrido_em) - agora, 2 * 3_600_000);
    assert.equal(e.atualizado_em, e.ocorrencias.at(-1).ocorrido_em, "I4");
    assert.equal(Date.parse(e.atualizado_em) - agora, 2 * 3_600_000, "atualizado_em está no futuro");
    assert.ok(!violacoes(e).some((x) => x.startsWith("I4")));
    // O coletor deve limitar a marca pelo Date: ele nunca passa de "agora".
    const r = await c.get(`/api/_/v2/entregas?busca=${m.codigo}`, token);
    const data = Date.parse(r.headers.get("date") as string);
    assert.ok(Date.parse(r.corpo.itens[0].atualizado_em) > data, "atualizado_em passa do Date");
    ctl.dados.desfazer(m.id);
  });

  it("ocorrencia_futura, variante `agora`: ocorrência no futuro, mas atualizado_em = agora", async () => {
    const m = ctl.dados.ocorrenciaFutura({ futuroMs: 2 * 3_600_000, variante: "agora" });
    const e = ctl.entrega(m.codigo) as any;
    const agora = Date.parse(ctl.estado().agoraSimulada);
    assert.equal(Date.parse(e.ocorrencias.at(-1).ocorrido_em) - agora, 2 * 3_600_000);
    assert.equal(Date.parse(e.atualizado_em), agora);
    ctl.dados.desfazer(m.id);
  });

  it("a variante padrão vem da opção `mutacaoAtualizadoEm`, e variante inválida é recusada", async () => {
    const x = await subir({ totalGeradas: 50, mutacaoAtualizadoEm: "agora" });
    const m = x.portal.controle.dados.ocorrenciaFutura({ futuroMs: 3_600_000 });
    const e = x.portal.controle.entrega(m.codigo) as any;
    assert.equal(e.atualizado_em, x.portal.controle.estado().agoraSimulada);
    assert.throws(() => ctl.dados.ocorrenciaFutura({ variante: "outra" as any }), /Variante inválida/);
  });

  it("desfazer restaura a entrega com atualizado_em = horário do desfazer (sem regredir em silêncio)", async () => {
    const alvo = emAndamento();
    const m = ctl.dados.ocorrenciaRetroativa({ codigo: alvo.codigo_rastreio });
    ctl.avancar(10 * 60_000);
    ctl.dados.desfazer(m.id);
    const e = ctl.entrega(alvo.codigo_rastreio) as any;
    assert.equal(e.atualizado_em, ctl.estado().agoraSimulada, "atualizado_em = horário do desfazer");
    assert.deepEqual(e.ocorrencias.slice(0, alvo.ocorrencias.length), alvo.ocorrencias, "o histórico voltou");
    assert.equal(e.status, alvo.status);
    assert.ok(Date.parse(e.atualizado_em) >= Date.parse(alvo.atualizado_em), "nunca regride");
    assert.ok(violacoes(e).every((x) => x.startsWith("I4")), "só a I4 deixa de valer (documentado)");
    await renovar();
    assert.equal(await incremental(alvo.atualizado_em, alvo.codigo_rastreio), 1);
  });

  it("mudanca_silenciosa: o campo muda sem nova ocorrência e sem avançar atualizado_em", async () => {
    await renovar();
    const alvo = (ctl.entregas() as any[]).find((e) => e.status === "entregue");
    const antes = (await c.get(`/api/_/v2/entregas/${alvo.codigo_rastreio}`, token)).corpo;
    const m = ctl.dados.mudancaSilenciosa({ codigo: alvo.codigo_rastreio, campo: "valor_frete" });
    const depois = (await c.get(`/api/_/v2/entregas/${alvo.codigo_rastreio}`, token)).corpo;
    assert.notEqual(depois.valor_frete, antes.valor_frete);
    assert.equal(depois.atualizado_em, antes.atualizado_em);
    assert.deepEqual(depois.ocorrencias, antes.ocorrencias);
    assert.deepEqual(depois.ultima_ocorrencia, antes.ultima_ocorrencia);
    // invisível ao incremental: a consulta por atualizado_desde logo depois não a traz de novo
    const incremental = await c.get(`/api/_/v2/entregas?atualizado_desde=${encodeURIComponent(ctl.estado().agoraSimulada)}`, token);
    assert.ok(!incremental.corpo.itens.some((i: any) => i.codigo_rastreio === alvo.codigo_rastreio));
    ctl.dados.desfazer(m.id);
    assert.equal((ctl.entrega(alvo.codigo_rastreio) as any).valor_frete, antes.valor_frete);
  });

  it("mudanca_silenciosa só mexe em campos públicos corrigíveis: nunca criado_em, codigo_rastreio, atualizado_em, status", () => {
    const alvo = (ctl.entregas() as any[])[0];
    for (const campo of ["criado_em", "codigo_rastreio", "atualizado_em", "status", "entregue_em", "ocorrencias", "plano", "seq"]) {
      assert.throws(() => ctl.dados.mudancaSilenciosa({ codigo: alvo.codigo_rastreio, campo, valor: "x" }), /não pode ser alterado/, campo);
    }
    assert.equal((ctl.entrega(alvo.codigo_rastreio) as any).criado_em, alvo.criado_em);
    for (const campo of ["valor_frete", "previsao_entrega", "destinatario.cidade", "origem.uf", "volumes"]) {
      assert.doesNotThrow(() => ctl.dados.mudancaSilenciosa({ codigo: alvo.codigo_rastreio, campo }), campo);
    }
    ctl.dados.desfazerTodas();
  });

  it("ocorrencia_no_meio: insere entre duas ocorrências; a lista e o atualizado_em não mudam, só o detalhe", async () => {
    await renovar();
    const alvo = (ctl.entregas() as any[]).find((e) => e.ocorrencias.length >= 3);
    const resumoAntes = (await c.get(`/api/_/v2/entregas?busca=${alvo.codigo_rastreio}`, token)).corpo.itens[0];
    const m = ctl.dados.ocorrenciaNoMeio({ codigo: alvo.codigo_rastreio });
    assert.equal(m.acao, "ocorrencia_no_meio");
    const d = (await c.get(`/api/_/v2/entregas/${alvo.codigo_rastreio}`, token)).corpo;
    assert.ok(EntregaDetalhe.safeParse(d).success);
    assert.equal(d.ocorrencias.length, alvo.ocorrencias.length + 1);
    const n = alvo.ocorrencias.length;
    // Por padrão, entre a penúltima e a última: a última continua a mesma.
    assert.deepEqual(d.ocorrencias.at(-1), alvo.ocorrencias.at(-1));
    assert.deepEqual(d.ocorrencias.slice(0, n - 1), alvo.ocorrencias.slice(0, n - 1));
    const nova = d.ocorrencias[n - 1];
    assert.ok(Date.parse(nova.ocorrido_em) >= Date.parse(alvo.ocorrencias[n - 2].ocorrido_em));
    assert.ok(Date.parse(nova.ocorrido_em) <= Date.parse(alvo.ocorrencias[n - 1].ocorrido_em));
    assert.equal(d.atualizado_em, alvo.atualizado_em, "atualizado_em não muda");
    assert.equal(d.status, alvo.status);
    const resumoDepois = (await c.get(`/api/_/v2/entregas?busca=${alvo.codigo_rastreio}`, token)).corpo.itens[0];
    assert.deepEqual(resumoDepois, resumoAntes, "a lista não muda (I4)");
    assert.deepEqual(violacoes(d), violacoes(alvo), "nenhuma invariante de I3 a I7 nova quebrada");
    ctl.dados.desfazer(m.id);
    // Posição explícita (logo depois do registro) e recusas.
    const m2 = ctl.dados.ocorrenciaNoMeio({ codigo: alvo.codigo_rastreio, apos: 0, tipo: "avaria" });
    assert.equal((ctl.entrega(alvo.codigo_rastreio) as any).ocorrencias[1].tipo, "avaria");
    ctl.dados.desfazer(m2.id);
    assert.throws(() => ctl.dados.ocorrenciaNoMeio({ codigo: alvo.codigo_rastreio, apos: 99 }), /apos precisa/);
    const unica = (ctl.entregas() as any[]).find((e) => e.ocorrencias.length === 1);
    if (unica) assert.throws(() => ctl.dados.ocorrenciaNoMeio({ codigo: unica.codigo_rastreio }), /menos de duas/);
  });

  it("painel_divergente: o painel soma delta a um status; lista e detalhe não mudam", async () => {
    await renovar();
    const antes = (await c.get("/api/_/v2/painel/resumo", token)).corpo.por_status;
    ctl.falhas.ativar("painel_divergente", { status: "cancelada", delta: 2, requisicoes: 1 });
    const depois = (await c.get("/api/_/v2/painel/resumo", token)).corpo.por_status;
    assert.equal(depois.cancelada, antes.cancelada + 2);
    assert.equal(depois.entregue, antes.entregue);
    assert.deepEqual((await c.get("/api/_/v2/painel/resumo", token)).corpo.por_status, antes, "esgotou");
  });

  it("mudanca_silenciosa aceita caminho aninhado, valor explícito e recusa campo inexistente", () => {
    const alvo = (ctl.entregas() as any[])[0];
    ctl.dados.mudancaSilenciosa({ codigo: alvo.codigo_rastreio, campo: "destinatario.nome", valor: "Outro Nome" });
    assert.equal((ctl.entrega(alvo.codigo_rastreio) as any).destinatario.nome, "Outro Nome");
    assert.throws(() => ctl.dados.mudancaSilenciosa({ codigo: alvo.codigo_rastreio, campo: "destinatario.nao_existe" }), /inexistente/);
    ctl.dados.desfazerTodas();
  });
});

describe("estado da conta e sessões", () => {
  it("liberado=false aparece em /conta/estado e no login; true volta ao normal", async () => {
    ctl.conta.definir({ liberado: false });
    assert.equal((await c.get("/api/_/conta/estado", token)).corpo.liberado, false);
    const login = await c.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(login.corpo.liberado, false);
    ctl.conta.definir({ liberado: true });
    assert.equal((await c.get("/api/_/conta/estado", token)).corpo.liberado, true);
  });

  it("encerrado=true aparece em /conta/estado; desligado, volta", async () => {
    ctl.conta.definir({ encerrado: true });
    assert.equal((await c.get("/api/_/conta/estado", token)).corpo.encerrado, true);
    ctl.conta.definir({ encerrado: false });
    assert.equal((await c.get("/api/_/conta/estado", token)).corpo.encerrado, false);
  });

  it("invalidar todas as sessões derruba tokens e cookies; um novo login recupera", async () => {
    const a = await c.entrar();
    const b = await c.entrar();
    assert.ok(ctl.sessoes.total() >= 2);
    ctl.sessoes.invalidarTodas();
    assert.equal(ctl.sessoes.total(), 0);
    for (const s of [a, b]) {
      assert.equal((await c.get("/api/_/conta/estado", s.token)).corpo.erro, "sessao_invalida");
      assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie: s.cookie })).corpo.erro, "sessao_invalida");
    }
    token = (await c.entrar()).token;
    assert.equal((await lista()).status, 200);
  });

  it("invalidar com manterTokens deixa o token valer até vencer, mas bloqueia a renovação", async () => {
    const a = await c.entrar();
    ctl.sessoes.invalidarTodas({ manterTokens: true });
    assert.equal((await c.get("/api/_/conta/estado", a.token)).status, 200);
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie: a.cookie })).status, 401);
    token = (await c.entrar()).token;
  });
});

describe("rotas HTTP /_controle", () => {
  const pedir = (metodo: string, caminho: string, corpo?: object) => c.pedir(metodo, `/_controle${caminho}`, { cliente: null, ...(corpo ? { corpo } : {}) });

  it("estado", async () => {
    const r = await pedir("GET", "/estado");
    assert.equal(r.status, 200);
    assert.equal(typeof r.corpo.entregas, "number");
    assert.ok(r.corpo.requisicoes.lista > 0);
  });

  it("falhas: ativar, listar e desligar por HTTP", async () => {
    let r = await pedir("POST", "/falhas/erro_500", { probabilidade: 1, alvo: "lista" });
    assert.equal(r.status, 200);
    assert.equal((await lista()).status, 500);
    assert.equal((await pedir("GET", "/falhas")).corpo[0].nome, "erro_500");
    r = await pedir("DELETE", "/falhas/erro_500");
    assert.equal(r.corpo.estavaAtiva, true);
    assert.equal((await lista()).status, 200);
    await pedir("POST", "/falhas/latencia", { ms: 10 });
    await pedir("POST", "/falhas/latencia/desligar");
    await pedir("POST", "/falhas/erro_429");
    await pedir("DELETE", "/falhas");
    assert.deepEqual((await pedir("GET", "/falhas")).corpo, []);
    assert.equal((await pedir("POST", "/falhas/inventada")).status, 400);
  });

  it("avançar, conta, sessões e dados por HTTP", async () => {
    const antes = ctl.estado().agoraSimulada;
    await pedir("POST", "/avancar", { minutos: 90 });
    assert.equal(Date.parse(ctl.estado().agoraSimulada) - Date.parse(antes), 90 * 60_000);
    await pedir("POST", "/conta", { encerrado: true });
    assert.equal(ctl.estado().conta.encerrado, true);
    await pedir("POST", "/conta", { encerrado: false });
    const inv = await pedir("POST", "/sessoes/invalidar");
    assert.equal(inv.status, 200);
    const m = (await pedir("POST", "/dados/remover_entrega")).corpo;
    assert.equal(m.acao, "remover_entrega");
    assert.equal(ctl.entrega(m.codigo), undefined);
    await pedir("POST", "/dados/desfazer", { id: m.id });
    assert.ok(ctl.entrega(m.codigo));
    assert.equal((await pedir("POST", "/dados/remover_entrega", { codigo: "NAO-EXISTE" })).status, 404);
    assert.equal((await pedir("POST", "/dados/status_novo")).status, 200);
    assert.equal((await pedir("POST", "/dados/ocorrencia_retroativa")).status, 200);
    assert.equal((await pedir("POST", "/dados/ocorrencia_futura")).status, 200);
    assert.equal((await pedir("POST", "/dados/mudanca_silenciosa")).status, 200);
    assert.equal((await pedir("POST", "/dados/ocorrencia_no_meio")).status, 200);
    assert.equal((await pedir("POST", "/dados/criar_entrega")).status, 200);
    assert.equal((await pedir("POST", "/dados/desfazer")).status, 200);
    assert.equal(ctl.estado().mudancas.length, 0);
  });

  it("rota desconhecida dá 404 e corpo inválido dá 400", async () => {
    assert.equal((await pedir("GET", "/nada")).status, 404);
    const r = await fetch(`${c.portal.url}/_controle/avancar`, { method: "POST", body: "{quebrado" });
    assert.equal(r.status, 400);
  });
});
