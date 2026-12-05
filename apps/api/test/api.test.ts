/**
 * Testes da API contra um Postgres de teste semeado.
 *
 * `DATABASE_URL_TESTE` é só a URL do SERVIDOR (como nos demais testes do projeto). O apoio de
 * `packages/banco/test/apoio.ts` cria um banco temporário próprio, já migrado (cópia de um
 * modelo), e o apaga no fim: nenhum banco existente é tocado. Sem a variável, o suíte é pulado.
 * Tudo fica num arquivo só porque os testes seguem uma ordem sobre o mesmo banco semeado.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { criarConexao, type Conexao } from "@rotacerta/banco";
import type { FastifyInstance } from "fastify";
import { criarBancoMigrado, encerrarBancos, PULAR, type BancoTeste } from "../../../packages/banco/test/apoio.ts";
import { semear } from "../scripts/semear.ts";
import { criarApp } from "../src/app.ts";

type Corpo = Record<string, any>;

describe("API (banco de teste)", { skip: PULAR }, () => {
  let banco: BancoTeste;
  let sql: Conexao;
  let app: FastifyInstance;
  let casos: Awaited<ReturnType<typeof semear>>["casos"];

  const get = async (url: string): Promise<{ status: number; corpo: Corpo }> => {
    const r = await app.inject({ method: "GET", url });
    return { status: r.statusCode, corpo: r.json() };
  };
  const post = async (url: string, cabecalhos: Record<string, string> = {}): Promise<{ status: number; corpo: Corpo }> => {
    const r = await app.inject({ method: "POST", url, headers: { "content-type": "application/json", ...cabecalhos }, payload: "{}" });
    return { status: r.statusCode, corpo: r.json() };
  };
  const contar = async (onde: string) => {
    const [l] = await sql.unsafe<{ n: number }[]>(`select count(*)::bigint as n from entregas where ${onde}`);
    return l!.n;
  };

  before(async () => {
    banco = await criarBancoMigrado();
    sql = banco.sql;
    try {
      casos = (await semear(sql, { total: 300, semente: 7 })).casos;
      app = await criarApp(sql);
    } catch (erro) {
      await banco.apagar();
      await encerrarBancos();
      throw erro;
    }
  });
  after(async () => {
    await app.close();
    await banco.apagar();
    await encerrarBancos();
  });

  describe("GET /api/entregas", () => {
    it("padrão: 20 por página, total das não ausentes, atualizado_ate", async () => {
      const { status, corpo } = await get("/api/entregas");
      assert.equal(status, 200);
      const visiveis = await contar("not ausente_no_portal");
      assert.equal(corpo.itens.length, 20);
      assert.equal(corpo.pagina, 1);
      assert.equal(corpo.por_pagina, 20);
      assert.equal(corpo.total, visiveis);
      assert.equal(corpo.total_paginas, Math.ceil(visiveis / 20));
      assert.ok(corpo.atualizado_ate);
      const [{ marca }] = await sql<{ marca: Date }[]>`select max(sincronizado_em) as marca from entregas`;
      assert.equal(corpo.atualizado_ate, marca.toISOString());
    });

    it("esconde as ausentes por padrão e as mostra com incluir_ausentes", async () => {
      const ausentes = await contar("ausente_no_portal");
      assert.equal(ausentes, 3);
      const padrao = await get("/api/entregas?por_pagina=100&busca=" + casos.ausentes[0]);
      assert.equal(padrao.corpo.total, 0);
      const com = await get("/api/entregas?incluir_ausentes=true&busca=" + casos.ausentes[0]);
      assert.equal(com.corpo.total, 1);
      assert.equal(com.corpo.itens[0].ausente_no_portal, true);
      const todas = await get("/api/entregas?incluir_ausentes=true");
      assert.equal(todas.corpo.total, (await contar("true")));
    });

    it("limites de paginação: máximo de 100 e parâmetros inválidos dão 400 em JSON", async () => {
      const cem = await get("/api/entregas?por_pagina=100");
      assert.equal(cem.corpo.itens.length, 100);
      for (const q of ["por_pagina=101", "pagina=0", "pagina=abc", "ordenar=codigo", "por_pagina=0"]) {
        const r = await get("/api/entregas?" + q);
        assert.equal(r.status, 400, q);
        assert.equal(r.corpo.erro, "parametros_invalidos");
        assert.equal(typeof r.corpo.mensagem, "string");
      }
    });

    it("combina UF, recorte, busca e corte inclusivo no horário de Brasília", async () => {
      const codigo = "RCFILTROURLSP";
      await sql`insert into entregas (codigo_rastreio, destinatario_uf, status, atualizado_em, bruto, hash_lista)
        values (${codigo}, 'SP', 'coletada', '2026-12-05T12:30:00Z', '{}', 'fixture')`;
      try {
        const q = new URLSearchParams({ recorte: "em_transito", uf_destino: "SP", busca: codigo, atualizado_desde: "2026-12-05T09:30" });
        const { status, corpo } = await get(`/api/entregas?${q}`);
        assert.equal(status, 200, JSON.stringify(corpo));
        assert.equal(corpo.total, 1);
        assert.equal(corpo.itens[0].codigo_rastreio, codigo);
        q.set("atualizado_desde", "2026-12-05T09:31");
        assert.equal((await get(`/api/entregas?${q}`)).corpo.total, 0);
        q.set("atualizado_desde", "2026-12-05T09:30");
        q.set("uf_destino", "RJ");
        assert.equal((await get(`/api/entregas?${q}`)).corpo.total, 0);
        q.set("uf_destino", "ZZ");
        assert.equal((await get(`/api/entregas?${q}`)).status, 400);
      } finally {
        await sql`delete from entregas where codigo_rastreio = ${codigo}`;
      }
    });

    it("os recortes da lista usam as mesmas contagens do painel", async () => {
      const painel = (await get("/api/painel")).corpo;
      for (const [recorte, total] of [
        ["em_transito", painel.indicadores.em_transito],
        ["atrasadas", painel.indicadores.atrasadas],
        ["entregues_hoje", painel.por_dia.at(-1).entregues],
      ]) {
        const resultado = await get(`/api/entregas?recorte=${recorte}`);
        assert.equal(resultado.status, 200, JSON.stringify(resultado.corpo));
        assert.equal(resultado.corpo.total, total, recorte);
      }
    });

    it("página além do fim devolve lista vazia, mantendo o total", async () => {
      const r = await get("/api/entregas?pagina=9999");
      assert.equal(r.status, 200);
      assert.deepEqual(r.corpo.itens, []);
      assert.ok(r.corpo.total > 0);
    });

    for (const [ordenar, campo, sentido] of [
      ["-criado_em", "criado_em", -1],
      ["-atualizado_em", "atualizado_em", -1],
      ["atualizado_em", "atualizado_em", 1],
    ] as const) {
      it(`ordenação ${ordenar} é estável: percorrer todas as páginas não repete nem pula`, async () => {
        const visiveis = await contar("not ausente_no_portal");
        const vistos: Corpo[] = [];
        for (let pagina = 1; ; pagina++) {
          const { corpo } = await get(`/api/entregas?ordenar=${ordenar}&por_pagina=37&pagina=${pagina}`);
          vistos.push(...corpo.itens);
          if (pagina >= corpo.total_paginas) break;
        }
        assert.equal(vistos.length, visiveis);
        assert.equal(new Set(vistos.map((i) => i.codigo_rastreio)).size, visiveis, "sem repetidos");
        // Ordem: pelo campo (nulos no fim) e, em empate, pelo código.
        for (let i = 1; i < vistos.length; i++) {
          const a = vistos[i - 1]![campo] as string | null;
          const b = vistos[i]![campo] as string | null;
          if (a === null) {
            assert.equal(b, null, "nulos só no fim");
            continue;
          }
          if (b === null) continue;
          const cmp = Date.parse(a) - Date.parse(b);
          assert.ok(cmp * sentido <= 0, `fora de ordem em ${i}`);
          if (cmp === 0) assert.ok(vistos[i - 1]!.codigo_rastreio < vistos[i]!.codigo_rastreio, "desempate por código");
        }
      });
    }

    it("filtra por status, inclusive um status que a interface não conhece", async () => {
      const entregue = await get("/api/entregas?status=entregue&por_pagina=100");
      assert.equal(entregue.corpo.total, await contar("status = 'entregue' and not ausente_no_portal"));
      assert.ok(entregue.corpo.itens.every((i: Corpo) => i.status === "entregue"));
      const retida = await get("/api/entregas?status=retida_fiscalizacao");
      assert.equal(retida.corpo.total, 2);
      assert.equal(retida.corpo.itens[0].status, "retida_fiscalizacao");
      const codigo = retida.corpo.itens[0].codigo_rastreio;
      const literal = " retida_fiscalizacao ";
      await sql`update entregas set status = ${literal} where codigo_rastreio = ${codigo}`;
      try {
        const comEspacos = await get(`/api/entregas?${new URLSearchParams({ status: literal })}`);
        assert.equal(comEspacos.status, 200);
        assert.equal(comEspacos.corpo.total, 1);
        assert.equal(comEspacos.corpo.itens[0].codigo_rastreio, codigo);
        assert.equal(comEspacos.corpo.itens[0].status, literal);
      } finally {
        await sql`update entregas set status = ${retida.corpo.itens[0].status} where codigo_rastreio = ${codigo}`;
      }
      const nenhum = await get("/api/entregas?status=nao_existe");
      assert.equal(nenhum.corpo.total, 0);
      assert.equal(nenhum.corpo.total_paginas, 0);
      assert.deepEqual(nenhum.corpo.itens, []);
    });

    it("busca por código, nota fiscal, pedido e destinatário, sem diferenciar maiúsculas", async () => {
      const [alvo] = await sql<{ codigo_rastreio: string; nota_fiscal: string; pedido_cliente: string; destinatario_nome: string }[]>`
        select codigo_rastreio, nota_fiscal, pedido_cliente, destinatario_nome from entregas
        where not ausente_no_portal and not formato_inesperado order by codigo_rastreio limit 1`;
      const achou = async (termo: string) => {
        const r = await get("/api/entregas?por_pagina=100&busca=" + encodeURIComponent(termo));
        return r.corpo.itens.map((i: Corpo) => i.codigo_rastreio) as string[];
      };
      assert.ok((await achou(alvo!.codigo_rastreio.toLowerCase())).includes(alvo!.codigo_rastreio));
      assert.ok((await achou(alvo!.nota_fiscal)).includes(alvo!.codigo_rastreio));
      assert.ok((await achou(alvo!.pedido_cliente)).includes(alvo!.codigo_rastreio));
      assert.ok((await achou(alvo!.destinatario_nome.slice(2, 12).toUpperCase())).includes(alvo!.codigo_rastreio));
      assert.deepEqual(await achou("zzzz-nao-existe"), []);
    });

    it("a busca é texto literal: % e _ não viram curinga", async () => {
      assert.equal((await get("/api/entregas?busca=" + encodeURIComponent("%"))).corpo.total, 0);
      assert.equal((await get("/api/entregas?busca=" + encodeURIComponent("_"))).corpo.total, 0);
      assert.equal((await get("/api/entregas?busca=" + encodeURIComponent("'; drop table entregas; --"))).corpo.total, 0);
      assert.ok((await contar("true")) > 0);
    });

    it("itens trazem os avisos, a última ocorrência e o estado da fila", async () => {
      const { corpo } = await get("/api/entregas?por_pagina=100&incluir_ausentes=true&ordenar=-criado_em");
      const pendente = corpo.itens.find((i: Corpo) => i.codigo_rastreio === casos.historico_pendente[0]);
      assert.equal(pendente.historico_pendente, true);
      assert.equal(pendente.estado_fila_historico, "pendente");
      assert.ok(pendente.ultima_ocorrencia.tipo);
      const semPedido = corpo.itens.find((i: Corpo) => i.codigo_rastreio === casos.historico_pendente[3]);
      assert.equal(semPedido.historico_pendente, true);
      assert.equal(semPedido.estado_fila_historico, null);
      const [esgotada] = await sql<{ codigo_rastreio: string }[]>`select codigo_rastreio from fila_detalhes where estado = 'esgotada' limit 1`;
      const filtrada = await get(`/api/entregas?busca=${encodeURIComponent(esgotada!.codigo_rastreio)}`);
      assert.equal(filtrada.corpo.itens[0].estado_fila_historico, "esgotada");
      const formato = corpo.itens.find((i: Corpo) => i.codigo_rastreio === casos.formato_inesperado[1]);
      assert.equal(formato.formato_inesperado, true);
      assert.equal(formato.atualizado_em, null);
    });
  });

  describe("GET /api/entregas/:codigo", () => {
    it("devolve todos os campos e o histórico completo, ordenado por seq", async () => {
      const [alvo] = await sql<{ codigo_rastreio: string }[]>`
        select e.codigo_rastreio from entregas e where e.status = 'entregue' and not e.historico_pendente
          and not e.formato_inesperado and not e.ausente_no_portal order by e.codigo_rastreio limit 1`;
      const { status, corpo } = await get(`/api/entregas/${alvo!.codigo_rastreio}`);
      assert.equal(status, 200);
      assert.equal(corpo.status, "entregue");
      assert.equal(typeof corpo.peso_kg, "number");
      assert.equal(typeof corpo.valor_frete, "number");
      assert.equal(typeof corpo.valor_mercadoria, "number");
      assert.ok(Number.isInteger(corpo.volumes));
      assert.match(corpo.previsao_entrega, /^\d{4}-\d{2}-\d{2}$/, "previsão como texto AAAA-MM-DD");
      assert.ok(corpo.entregue_em);
      assert.ok(corpo.ocorrencias.length >= 3);
      corpo.ocorrencias.forEach((o: Corpo, i: number) => assert.equal(o.seq, i));
      assert.equal(corpo.ocorrencias[0].tipo, "entrega_registrada");
      assert.equal(corpo.ocorrencias.at(-1).tipo, "entrega_realizada");
      assert.equal(corpo.ocorrencias.at(-1).tipo, corpo.ultima_ocorrencia.tipo);
      assert.equal(corpo.historico_pendente, false);
      assert.deepEqual(corpo.alertas, []);
    });

    it("histórico pendente: o histórico guardado está atrás da última ocorrência da lista", async () => {
      const { corpo } = await get(`/api/entregas/${casos.historico_pendente[0]}`);
      assert.equal(corpo.historico_pendente, true);
      assert.notEqual(corpo.ocorrencias.at(-1)?.tipo, corpo.ultima_ocorrencia.tipo);
    });

    it("formato inesperado: campos inválidos e alerta da entrega", async () => {
      const { corpo } = await get(`/api/entregas/${casos.formato_inesperado[0]}`);
      assert.equal(corpo.formato_inesperado, true);
      assert.deepEqual(corpo.campos_invalidos, ["valor_frete"]);
      assert.equal(corpo.valor_frete, null);
      assert.equal(corpo.alertas.length, 1);
      assert.equal(corpo.alertas[0].tipo, "formato_inesperado");
    });

    it("ausente no portal: traz ausente_desde; status desconhecido sai literal", async () => {
      const ausente = (await get(`/api/entregas/${casos.ausentes[0]}`)).corpo;
      assert.equal(ausente.ausente_no_portal, true);
      assert.ok(ausente.ausente_desde);
      const retida = (await get(`/api/entregas/${casos.status_desconhecido[0]}`)).corpo;
      assert.equal(retida.status, "retida_fiscalizacao");
      assert.equal(retida.ocorrencias.at(-1).tipo, "retencao_fiscal");
    });

    it("404 em JSON para código inexistente ou estranho", async () => {
      for (const codigo of ["RCNAOEXISTE", "..%2F..%2Fetc", "%27%20or%201%3D1"]) {
        const r = await get(`/api/entregas/${codigo}`);
        assert.equal(r.status, 404, codigo);
        assert.equal(r.corpo.erro, "nao_encontrado");
        assert.equal(typeof r.corpo.mensagem, "string");
      }
    });
  });

  describe("POST /api/entregas/:codigo/atualizar", () => {
    const fila = async (codigo: string) => {
      const [l] = await sql<Corpo[]>`select * from fila_detalhes where codigo_rastreio = ${codigo}`;
      return l;
    };

    it("404 para código inexistente e nada entra na fila", async () => {
      const r = await post("/api/entregas/RCNAOEXISTE/atualizar");
      assert.equal(r.status, 404);
      assert.equal(await fila("RCNAOEXISTE"), undefined);
    });

    it("pede o detalhe com prioridade 0 e é idempotente (uma linha; repetido em 10 s não sobe a versão)", async () => {
      const codigo = casos.historico_pendente[4]!;
      assert.equal(await fila(codigo), undefined);
      const antes = await contar("true");
      const um = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(um.status, 200);
      assert.equal(um.corpo.prioridade, 0);
      assert.equal(um.corpo.estado, "pendente");
      assert.equal(um.corpo.versao, 1);
      const dois = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(dois.corpo.versao, 1, "dentro da janela de 10 s a versão não sobe");
      assert.equal(dois.corpo.solicitado_em, um.corpo.solicitado_em);
      // Fora da janela, um novo pedido conta de novo.
      await sql`update fila_detalhes set solicitado_em = now() - interval '30 seconds' where codigo_rastreio = ${codigo}`;
      const tres = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(tres.corpo.versao, 2);
      const [{ n }] = await sql<{ n: number }[]>`select count(*)::bigint as n from fila_detalhes where codigo_rastreio = ${codigo}`;
      assert.equal(n, 1);
      const linha = await fila(codigo);
      assert.equal(linha!.prioridade, 0);
      assert.equal(linha!.motivo, "interface");
      assert.equal(await contar("true"), antes, "a API não altera entregas");
    });

    it("eleva a prioridade de um pedido que já estava na fila (3 -> 0) e zera a ordem", async () => {
      const [{ codigo_rastreio: codigo }] = await sql<{ codigo_rastreio: string }[]>`
        select codigo_rastreio from fila_detalhes where prioridade = 3 and ordem <> 0 limit 1`;
      const antes = await fila(codigo!);
      const r = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(r.corpo.prioridade, 0);
      const depois = (await fila(codigo!))!;
      assert.equal(depois.prioridade, 0);
      assert.equal(depois.ordem, 0);
      assert.equal(depois.versao, antes!.versao + 1);
    });

    it("mantém o backoff de uma entrega em que o portal falhou e informa a hora", async () => {
      const [{ codigo_rastreio: codigo }] = await sql<{ codigo_rastreio: string }[]>`
        select codigo_rastreio from fila_detalhes where prioridade = 2 and estado = 'pendente' limit 1`;
      await sql`update fila_detalhes set tentativas = 2, proxima_tentativa_em = now() + interval '5 minutes' where codigo_rastreio = ${codigo!}`;
      const antes = await fila(codigo!);
      const r = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(r.status, 200);
      assert.equal(r.corpo.prioridade, 0);
      assert.equal(r.corpo.tentativas, 2);
      assert.equal(r.corpo.proxima_tentativa_em, antes!.proxima_tentativa_em.toISOString(), "o backoff não é furado");
      assert.ok(Date.parse(r.corpo.proxima_tentativa_em) > Date.now() + 4 * 60_000);
      // O detalhe da entrega expõe o mesmo, para a interface explicar a espera.
      const d = (await get(`/api/entregas/${codigo}`)).corpo;
      assert.equal(d.fila.tentativas, 2);
      assert.equal(d.fila.proxima_tentativa_em, r.corpo.proxima_tentativa_em);
    });

    it("recusa pedido de outra origem (403) e corpo que não é JSON (415)", async () => {
      const codigo = casos.historico_pendente[5]!;
      const cruzado = await post(`/api/entregas/${codigo}/atualizar`, { "sec-fetch-site": "cross-site" });
      assert.equal(cruzado.status, 403);
      assert.equal(cruzado.corpo.erro, "origem_nao_permitida");
      const mesmo = await post(`/api/entregas/${codigo}/atualizar`, { "sec-fetch-site": "same-origin" });
      assert.equal(mesmo.status, 200);
      const texto = await app.inject({ method: "POST", url: `/api/entregas/${codigo}/atualizar`, headers: { "content-type": "text/plain" }, payload: "x" });
      assert.equal(texto.statusCode, 415);
      const semTipo = await app.inject({ method: "POST", url: `/api/entregas/${codigo}/atualizar` });
      assert.equal(semTipo.statusCode, 415);
    });

    it("reabre uma entrega esgotada: pendente, sem tentativas, para já", async () => {
      const [{ codigo_rastreio: codigo }] = await sql<{ codigo_rastreio: string }[]>`
        select codigo_rastreio from fila_detalhes where estado = 'esgotada' limit 1`;
      const antes = await fila(codigo!);
      assert.equal(antes!.tentativas, 6);
      // Próxima tentativa no futuro, para provar que o pedido a traz de volta para agora.
      await sql`update fila_detalhes set proxima_tentativa_em = now() + interval '1 hour' where codigo_rastreio = ${codigo!}`;
      const r = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(r.corpo.estado, "pendente");
      const depois = await fila(codigo!);
      assert.equal(depois!.estado, "pendente");
      assert.equal(depois!.tentativas, 0);
      assert.equal(depois!.prioridade, 0);
      assert.equal(depois!.versao, antes!.versao + 1);
      assert.ok(depois!.proxima_tentativa_em.getTime() <= Date.now() + 1000);
    });
  });

  describe("GET /api/status", () => {
    it("lista os status que existem no banco, com contagem, sem lista fixa", async () => {
      const { corpo } = await get("/api/status");
      const porStatus = Object.fromEntries(corpo.itens.map((i: Corpo) => [i.status, i.total]));
      assert.equal(porStatus.retida_fiscalizacao, 2);
      assert.equal(corpo.ausentes, 3);
      assert.equal(corpo.total, await contar("not ausente_no_portal"));
      assert.equal(Object.values<number>(porStatus).reduce((s, n) => s + n, 0), corpo.total);
      // Status novo aparece sozinho.
      const [{ status: original }] = await sql<{ status: string }[]>`select status from entregas where codigo_rastreio = ${casos.campo_novo[0]!}`;
      await sql`update entregas set status = 'status_novo_do_portal' where codigo_rastreio = ${casos.campo_novo[0]!}`;
      const depois = (await get("/api/status")).corpo;
      assert.ok(depois.itens.some((i: Corpo) => i.status === "status_novo_do_portal"));
      await sql`update entregas set status = ${original} where codigo_rastreio = ${casos.campo_novo[0]!}`;
    });
  });

  describe("GET /api/status com incluir_ausentes", () => {
    it("as contagens acompanham o critério da lista", async () => {
      const sem = (await get("/api/status")).corpo;
      const com = (await get("/api/status?incluir_ausentes=true")).corpo;
      assert.equal(com.total, sem.total + 3);
      assert.equal(com.total, (await get("/api/entregas?incluir_ausentes=true")).corpo.total);
      assert.equal(sem.total, (await get("/api/entregas")).corpo.total);
      assert.equal(com.ausentes, 3);
      assert.equal((await get("/api/status?incluir_ausentes=talvez")).status, 200, "valor desconhecido vira falso, como na lista");
    });
  });

  describe("GET /api/sincronizacao", () => {
    it("traz modo, carga, rotas, fila, contagem local × painel e alertas", async () => {
      const { status, corpo } = await get("/api/sincronizacao");
      assert.equal(status, 200);
      assert.equal(corpo.coletor.modo, "operando");
      assert.equal(corpo.carga.concluida, true);
      assert.equal(corpo.carga.percentual, 100);
      assert.deepEqual(corpo.rotas.map((r: Corpo) => r.rota), ["login", "renovar", "conta", "lista", "detalhe", "painel"]);
      assert.equal(corpo.rotas.find((r: Corpo) => r.rota === "detalhe").estado, "limitada");
      assert.ok(corpo.fila.pendentes > 0);
      assert.equal(corpo.fila.esgotadas, 1, "2 semeadas, 1 reaberta pelo teste de atualizar");
      assert.ok(corpo.fila.por_prioridade.some((p: Corpo) => p.prioridade === 0), "o pedido da interface aparece na prioridade 0");
      assert.equal(corpo.historicos_pendentes, 9);
      assert.equal(corpo.entregas.ausentes, 3);
      assert.equal(corpo.entregas.formato_inesperado, 3);
      const entregue = corpo.contagem.itens.find((i: Corpo) => i.status === "entregue");
      assert.equal(entregue.painel, entregue.local + 1, "divergência semeada");
      assert.equal(corpo.contagem.divergente_ciclos, 2);
      assert.equal(corpo.alertas.abertos, 3, "o alerta resolvido não conta");
      assert.equal(corpo.alertas.itens.length, 3);
      assert.equal(corpo.conta.nome_empresa, "Empresa de Desenvolvimento Ltda");
    });

    it("a linha Total bate com a soma das linhas (mais as entregas sem status)", async () => {
      const { corpo } = await get("/api/sincronizacao");
      const somaLocal = corpo.contagem.itens.reduce((s: number, i: Corpo) => s + i.local, 0);
      assert.equal(somaLocal + corpo.contagem.sem_status, corpo.contagem.total_local);
      const somaPainel = corpo.contagem.itens.reduce((s: number, i: Corpo) => s + (i.painel ?? 0), 0);
      assert.equal(somaPainel, corpo.contagem.total_painel);
      // Uma entrega sem status entra na linha "sem status", não some do total.
      const [{ codigo_rastreio: c }] = await sql<{ codigo_rastreio: string }[]>`select codigo_rastreio from entregas where status = 'entregue' and not ausente_no_portal limit 1`;
      await sql`update entregas set status = null where codigo_rastreio = ${c!}`;
      const depois = (await get("/api/sincronizacao")).corpo;
      assert.equal(depois.contagem.sem_status, 1);
      assert.equal(depois.contagem.itens.reduce((s: number, i: Corpo) => s + i.local, 0) + 1, depois.contagem.total_local);
      await sql`update entregas set status = 'entregue' where codigo_rastreio = ${c!}`;
    });

    it("lista as entregas ausentes e as de formato inesperado, com os campos inválidos", async () => {
      const { corpo } = await get("/api/sincronizacao");
      assert.deepEqual(corpo.entregas.ausentes_itens.map((a: Corpo) => a.codigo_rastreio).sort(), [...casos.ausentes].sort());
      assert.ok(corpo.entregas.ausentes_itens.every((a: Corpo) => a.ausente_desde));
      const porCodigo = Object.fromEntries(corpo.entregas.formato_inesperado_itens.map((f: Corpo) => [f.codigo_rastreio, f.campos_invalidos]));
      assert.deepEqual(porCodigo[casos.formato_inesperado[0]!], ["valor_frete"]);
      assert.equal(corpo.entregas.formato_inesperado_itens.length, 3);
      assert.equal(corpo.fila.esgotadas_itens.length, corpo.fila.esgotadas);
    });

    it("com o coletor em espera ou parado continua respondendo", async () => {
      for (const modo of ["espera", "parado", "iniciando", "carga"]) {
        await sql`update estado_coletor set modo = ${modo}, motivo_modo = 'teste' where id = 1`;
        const r = await get("/api/sincronizacao");
        assert.equal(r.status, 200);
        assert.equal(r.corpo.coletor.modo, modo);
        assert.equal((await get("/api/entregas")).status, 200);
      }
      await sql`update estado_coletor set modo = 'operando' where id = 1`;
    });
  });

  describe("reconciliação: estado em /api/sincronizacao e POST /api/reconciliar", () => {
    const reconciliacao = async () => (await get("/api/sincronizacao")).corpo.reconciliacao as Corpo;
    const pedidoNoBanco = async () =>
      (await sql<{ reconciliar_pedido_em: Date | null }[]>`select reconciliar_pedido_em from atividade_interface where id = 1`)[0]!.reconciliar_pedido_em;
    /** Restaura o estado semeado: varredura concluída há 30 min e nenhum pedido. */
    const restaurar = async () => {
      await sql`update estado_coletor set varredura_etapa = null, varredura_offset = 300, varredura_total_inicial = 300,
          varredura_passadas_complementares = 0, varredura_iniciada_em = now() - interval '3 hours',
          ultima_reconciliacao_em = now() - interval '30 minutes' where id = 1`;
      await sql`update atividade_interface set reconciliar_pedido_em = null where id = 1`;
    };
    after(restaurar);

    it("varredura concluída (semeada): sem andamento, sem pedido, com resumo", async () => {
      await restaurar();
      const r = await reconciliacao();
      assert.equal(r.em_andamento, false);
      assert.equal(r.etapa, null);
      assert.equal(r.percentual, null);
      assert.equal(r.pedido_em, null);
      assert.equal(r.pedido_pendente, false);
      assert.ok(r.ultima_em);
      assert.equal(r.total_inicial, 300);
      assert.deepEqual(r.resumo, { entregas: 300, divergencias: 3, candidatas: 2, ausentes_marcadas: 1, painel_confere: false, duracao_s: 42 });
    });

    it("etapa e progresso: lendo mostra offset sobre o total; candidatas e painel mostram 100", async () => {
      await sql`update estado_coletor set varredura_etapa = 'lendo', varredura_offset = 75, varredura_total_inicial = 300,
          varredura_passadas_complementares = 1, varredura_iniciada_em = now() - interval '20 seconds' where id = 1`;
      let r = await reconciliacao();
      assert.equal(r.em_andamento, true);
      assert.equal(r.etapa, "lendo");
      assert.equal(r.varredura_offset, 75);
      assert.equal(r.percentual, 25);
      assert.equal(r.passadas_complementares, 1);
      for (const etapa of ["candidatas", "painel"]) {
        await sql`update estado_coletor set varredura_etapa = ${etapa} where id = 1`;
        r = await reconciliacao();
        assert.equal(r.etapa, etapa);
        assert.equal(r.percentual, 100);
      }
      // Total desconhecido ou 0: sem divisão por zero.
      await sql`update estado_coletor set varredura_etapa = 'lendo', varredura_total_inicial = 0 where id = 1`;
      assert.equal((await reconciliacao()).percentual, null);
      await sql`update estado_coletor set varredura_total_inicial = null, varredura_offset = null where id = 1`;
      const sem = await reconciliacao();
      assert.equal(sem.percentual, null);
      assert.equal(sem.em_andamento, true);
      // Offset além do total (lista cresceu durante a varredura): limitado a 100.
      await sql`update estado_coletor set varredura_total_inicial = 100, varredura_offset = 140 where id = 1`;
      assert.equal((await reconciliacao()).percentual, 100);
      // Uma etapa que esta versão não conhece continua sendo "em andamento", sem derrubar a resposta.
      await sql`alter table estado_coletor drop constraint if exists estado_coletor_varredura_etapa_check`;
      await sql`update estado_coletor set varredura_etapa = 'etapa_nova' where id = 1`;
      const nova = await get("/api/sincronizacao");
      assert.equal(nova.status, 200);
      assert.equal(nova.corpo.reconciliacao.etapa, "etapa_nova");
      assert.equal(nova.corpo.reconciliacao.em_andamento, true);
      await sql`update estado_coletor set varredura_etapa = null where id = 1`;
      await sql`alter table estado_coletor add constraint estado_coletor_varredura_etapa_check check (varredura_etapa in ('lendo', 'candidatas', 'painel'))`;
      await restaurar();
    });

    it("resumo: chaves ausentes e formatos inesperados viram nulo, sem quebrar a resposta", async () => {
      const casos: [unknown, unknown][] = [
        [{}, { entregas: null, divergencias: null, candidatas: null, ausentes_marcadas: null, painel_confere: null, duracao_s: null }],
        [{ entregas: 10 }, { entregas: 10, divergencias: null, candidatas: null, ausentes_marcadas: null, painel_confere: null, duracao_s: null }],
        [{ entregas: "10", divergencias: -1, candidatas: 1.5, ausentes_marcadas: null, painel_confere: "sim", duracao_s: "rápido" },
          { entregas: null, divergencias: null, candidatas: null, ausentes_marcadas: null, painel_confere: null, duracao_s: null }],
        [{ entregas: 5, painel_confere: true, duracao_ms: 41_250, chave_nova: { a: 1 } },
          { entregas: 5, divergencias: null, candidatas: null, ausentes_marcadas: null, painel_confere: true, duracao_s: 41.3 }],
        [[1, 2, 3], null],
        ["texto", null],
        [42, null],
        [null, null],
      ];
      for (const [bruto, esperado] of casos) {
        await sql`update estado_coletor set ultima_reconciliacao_resumo = ${sql.json(bruto as never)} where id = 1`;
        const r = await get("/api/sincronizacao");
        assert.equal(r.status, 200, JSON.stringify(bruto));
        assert.deepEqual(r.corpo.reconciliacao.resumo, esperado, JSON.stringify(bruto));
      }
      await sql`update estado_coletor set ultima_reconciliacao_resumo = null where id = 1`;
      assert.equal((await reconciliacao()).resumo, null);
    });

    it("antes da primeira reconciliação: tudo nulo ou falso", async () => {
      const [orig] = await sql<{ varredura_id: number; contagem_divergente_ciclos: number; painel_por_status: unknown }[]>`
        select varredura_id, contagem_divergente_ciclos, painel_por_status from estado_coletor where id = 1`;
      await sql`update estado_coletor set varredura_id = 0, varredura_offset = null, varredura_iniciada_em = null,
          ultima_reconciliacao_em = null, varredura_etapa = null, varredura_total_inicial = null, ultima_reconciliacao_resumo = null,
          varredura_passadas_complementares = 0, varredura_teve_erro = false, painel_por_status = null, contagem_divergente_ciclos = 0 where id = 1`;
      await sql`update atividade_interface set reconciliar_pedido_em = null where id = 1`;
      const r = await get("/api/sincronizacao");
      assert.equal(r.status, 200);
      assert.deepEqual(r.corpo.reconciliacao, {
        varredura_id: 0, varredura_offset: null, varredura_iniciada_em: null, varredura_teve_erro: false, ultima_em: null,
        em_andamento: false, etapa: null, total_inicial: null, passadas_complementares: 0, percentual: null,
        pedido_em: null, pedido_pendente: false, resumo: null,
      });
      assert.equal(r.corpo.contagem.divergente_ciclos, 0);
      assert.equal(r.corpo.contagem.total_painel, null);
      // E o primeiro pedido é aceito.
      const p = await post("/api/reconciliar");
      assert.equal(p.status, 200);
      assert.equal(p.corpo.registrado, true);
      assert.equal(p.corpo.reconciliacao.pedido_pendente, true, "sem varredura anterior, qualquer pedido está pendente");
      await restaurar();
      await sql`update estado_coletor set varredura_id = ${orig!.varredura_id}, contagem_divergente_ciclos = ${orig!.contagem_divergente_ciclos},
          painel_por_status = ${sql.json(orig!.painel_por_status as never)} where id = 1`;
    });

    it("POST grava o pedido: pendente enquanto for mais novo que o início da última varredura", async () => {
      await restaurar();
      const antes = Date.now();
      const r = await post("/api/reconciliar");
      assert.equal(r.status, 200);
      assert.equal(r.corpo.registrado, true);
      const gravado = await pedidoNoBanco();
      assert.ok(gravado && gravado.getTime() >= antes - 2000 && gravado.getTime() <= Date.now() + 2000);
      assert.equal(r.corpo.reconciliar_pedido_em, gravado!.toISOString());
      assert.equal(r.corpo.reconciliacao.pedido_em, gravado!.toISOString());
      assert.equal(r.corpo.reconciliacao.pedido_pendente, true);
      assert.equal(r.corpo.reconciliacao.em_andamento, false);
      assert.equal((await reconciliacao()).pedido_pendente, true);

      // O coletor começa a varredura: o início fica mais novo que o pedido e o pedido deixa de estar pendente.
      await sql`update estado_coletor set varredura_etapa = 'lendo', varredura_offset = 0, varredura_iniciada_em = now() + interval '1 second' where id = 1`;
      const andamento = await reconciliacao();
      assert.equal(andamento.pedido_pendente, false);
      assert.equal(andamento.em_andamento, true);
      await restaurar();
    });

    it("idempotente: segundo pedido em menos de 30 s devolve o existente, sem regravar", async () => {
      await restaurar();
      const um = await post("/api/reconciliar");
      assert.equal(um.corpo.registrado, true);
      const instante = await pedidoNoBanco();
      const dois = await post("/api/reconciliar");
      const tres = await post("/api/reconciliar");
      for (const r of [dois, tres]) {
        assert.equal(r.status, 200);
        assert.equal(r.corpo.registrado, false);
        assert.equal(r.corpo.reconciliar_pedido_em, instante!.toISOString());
        assert.equal(r.corpo.reconciliacao.pedido_pendente, true);
      }
      assert.equal((await pedidoNoBanco())!.getTime(), instante!.getTime());
      // Depois de 30 s o pedido é aceito de novo.
      await sql`update atividade_interface set reconciliar_pedido_em = now() - interval '31 seconds' where id = 1`;
      const quatro = await post("/api/reconciliar");
      assert.equal(quatro.corpo.registrado, true);
      assert.ok((await pedidoNoBanco())!.getTime() > instante!.getTime() - 1);
      await restaurar();
    });

    it("cliques simultâneos gravam um pedido só", async () => {
      await restaurar();
      const respostas = await Promise.all(Array.from({ length: 6 }, () => post("/api/reconciliar")));
      assert.equal(respostas.filter((r) => r.corpo.registrado).length, 1);
      assert.equal(new Set(respostas.map((r) => r.corpo.reconciliar_pedido_em)).size, 1);
      await restaurar();
    });

    it("com varredura em andamento não grava pedido novo: devolve o estado", async () => {
      await restaurar();
      await sql`update estado_coletor set varredura_etapa = 'candidatas', varredura_iniciada_em = now() - interval '10 seconds' where id = 1`;
      const r = await post("/api/reconciliar");
      assert.equal(r.status, 200);
      assert.equal(r.corpo.registrado, false);
      assert.equal(r.corpo.reconciliar_pedido_em, null);
      assert.equal(r.corpo.reconciliacao.em_andamento, true);
      assert.equal(await pedidoNoBanco(), null);
      await restaurar();
    });

    it("recusa pedido de outra origem (403) e corpo que não é JSON (415), sem gravar", async () => {
      await restaurar();
      const cruzado = await post("/api/reconciliar", { "sec-fetch-site": "cross-site" });
      assert.equal(cruzado.status, 403);
      assert.equal(cruzado.corpo.erro, "origem_nao_permitida");
      const texto = await app.inject({ method: "POST", url: "/api/reconciliar", headers: { "content-type": "text/plain" }, payload: "x" });
      assert.equal(texto.statusCode, 415);
      const semTipo = await app.inject({ method: "POST", url: "/api/reconciliar" });
      assert.equal(semTipo.statusCode, 415);
      assert.equal(await pedidoNoBanco(), null);
      const mesmo = await post("/api/reconciliar", { "sec-fetch-site": "same-origin" });
      assert.equal(mesmo.status, 200);
      assert.equal(mesmo.corpo.registrado, true);
      await restaurar();
    });

    it("GET não aceita escrita nesta rota", async () => {
      const r = await app.inject({ method: "GET", url: "/api/reconciliar" });
      assert.equal(r.statusCode, 404);
    });
  });

  describe("segredos", () => {
    it("sessao_portal nunca aparece, nem envio_link nem chaves de contadores sensíveis", async () => {
      await sql`update sessao_portal set cookie_rt = 'SEGREDO-COOKIE', access_token = 'SEGREDO-TOKEN', expira_em = now() + interval '1 hour'`;
      await sql`update estado_coletor set
          conta_estado = ${sql.json({ nome_empresa: "X", login: "SEGREDO-LOGIN", liberado: true, encerrado: false, fim_em: "2026-12-08T07:00:00-03:00", envio_link: "SEGREDO-LINK" })},
          contadores = ${sql.json({ requisicoes: 5, token_novo: "SEGREDO-CONTADOR", ok: true })}
        where id = 1`;
      const [d] = await sql<{ codigo_rastreio: string }[]>`select codigo_rastreio from entregas limit 1`;
      const urls = ["/api/entregas", `/api/entregas/${d!.codigo_rastreio}`, "/api/status", "/api/sincronizacao", "/api/saude"];
      for (const u of urls) {
        const r = await app.inject({ method: "GET", url: u });
        assert.ok(!r.body.includes("SEGREDO"), `${u} vazou um segredo`);
        assert.ok(!/cookie_rt|access_token|envio_link/.test(r.body), `${u} expõe campo de sessão`);
      }
      const sinc = (await get("/api/sincronizacao")).corpo;
      assert.equal(sinc.contadores.requisicoes, 5);
      assert.equal("ok" in sinc.contadores, false, "só números saem em contadores");
      assert.equal("token_novo" in sinc.contadores, false);
      await sql`update sessao_portal set cookie_rt = null, access_token = null, expira_em = null`;
    });
  });

  describe("texto livre e dados estranhos do coletor", () => {
    const SEGREDOS = ["eyJhbGciOi.eyJzdWIiOiIx.assinatura123", "Bearer tokenzinho99", "rc_rt=cookiesecreto", "SEGREDOLINK", "valorcookie777"];
    const sujo = `falhou: eyJhbGciOi.eyJzdWIiOiIx.assinatura123 Authorization: Bearer tokenzinho99 rc_rt=cookiesecreto Set-Cookie: sid=valorcookie777; Path=/ GET /envio/SEGREDOLINK/dados`;
    const limpo = (texto: string) => SEGREDOS.every((s) => !texto.includes(s));

    it("redige segredos em erros, motivo e detalhes de alerta; detalhes que não são objeto viram {}", async () => {
      await sql`update saude_rotas set ultimo_erro = ${sujo} where rota = 'lista'`;
      await sql`update estado_coletor set motivo_modo = ${sujo}, contadores = ${sql.json({ requisicoes: 7, texto: "abc", grupo: { erros: 2, ok: true, nome: "x" }, lista: [1, 2], nada: null })} where id = 1`;
      const [{ codigo_rastreio: c }] = await sql<{ codigo_rastreio: string }[]>`select codigo_rastreio from entregas where not ausente_no_portal limit 1`;
      await sql`insert into fila_detalhes (codigo_rastreio, prioridade, motivo, estado, tentativas, ultimo_erro)
        values (${c!}, 3, 'carga_inicial', 'esgotada', 6, ${sujo}) on conflict (codigo_rastreio) do update set estado = 'esgotada', ultimo_erro = ${sujo}`;
      await sql`insert into alertas (chave, tipo, codigo_rastreio, detalhes) values
        ('x:objeto', 'teste', ${c!}, ${sql.json({ erro: sujo, aninhado: { lista: [sujo] } })}),
        ('x:array', 'teste', ${c!}, ${sql.json([1, 2])}),
        ('x:texto', 'teste', ${c!}, ${sql.json(sujo)}),
        ('x:nulo', 'teste', null, 'null'::jsonb)`;

      const r = await app.inject({ method: "GET", url: "/api/sincronizacao" });
      assert.equal(r.statusCode, 200);
      assert.ok(limpo(r.body), "algum segredo vazou na sincronização");
      assert.ok(r.body.includes("<REDIGIDO>"));
      const corpo = r.json();
      assert.deepEqual(corpo.contadores, { requisicoes: 7, "grupo.erros": 2 });
      const porChave = Object.fromEntries(corpo.alertas.itens.map((a: Corpo) => [a.chave, a.detalhes]));
      assert.deepEqual(porChave["x:array"], {});
      assert.deepEqual(porChave["x:texto"], {});
      assert.deepEqual(porChave["x:nulo"], {});
      assert.ok(limpo(JSON.stringify(porChave["x:objeto"])));
      const d = await app.inject({ method: "GET", url: `/api/entregas/${c}` });
      assert.equal(d.statusCode, 200);
      assert.ok(limpo(d.body));
      assert.equal(d.json().alertas.filter((a: Corpo) => Object.keys(a.detalhes).length === 0).length, 2);

      await sql`delete from alertas where chave like 'x:%'`;
      await sql`delete from fila_detalhes where codigo_rastreio = ${c!} and estado = 'esgotada' and ultimo_erro = ${sujo}`;
      await sql`update saude_rotas set ultimo_erro = null where rota = 'lista'`;
      await sql`update estado_coletor set motivo_modo = null, contadores = '{"requisicoes": 5}' where id = 1`;
    });
  });

  describe("sinal de atividade da interface", () => {
    const ativaEm = async () => (await sql<{ ativa_em: Date | null }[]>`select ativa_em from atividade_interface where id = 1`)[0]!.ativa_em;
    const esperar = async (condicao: () => Promise<boolean>) => {
      for (let i = 0; i < 40; i++) {
        if (await condicao()) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };

    it("cada rota de leitura marca ativa_em; /api/saude não marca", async () => {
      for (const url of ["/api/entregas?por_pagina=1", "/api/entregas/" + casos.ausentes[0], "/api/status", "/api/sincronizacao"]) {
        await sql`update atividade_interface set ativa_em = null where id = 1`;
        await app.inject({ method: "GET", url });
        assert.ok(await esperar(async () => (await ativaEm()) !== null), `${url} não marcou a atividade`);
      }
      await sql`update atividade_interface set ativa_em = null where id = 1`;
      await app.inject({ method: "GET", url: "/api/saude" });
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(await ativaEm(), null, "/api/saude não conta");
    });

    it("no máximo uma escrita a cada 5 s: requisição recente não regrava; antiga regrava", async () => {
      await sql`update atividade_interface set ativa_em = null where id = 1`;
      await app.inject({ method: "GET", url: "/api/status" });
      assert.ok(await esperar(async () => (await ativaEm()) !== null));
      const primeira = await ativaEm();
      await app.inject({ method: "GET", url: "/api/status" });
      await app.inject({ method: "GET", url: "/api/entregas?por_pagina=1" });
      await new Promise((r) => setTimeout(r, 150));
      assert.equal((await ativaEm())!.getTime(), primeira!.getTime(), "dentro de 5 s não grava de novo");
      await sql`update atividade_interface set ativa_em = now() - interval '10 seconds' where id = 1`;
      await app.inject({ method: "GET", url: "/api/status" });
      assert.ok(await esperar(async () => Date.now() - (await ativaEm())!.getTime() < 3000), "depois de 5 s grava de novo");
    });

    it("a resposta não falha se o sinal falha", async () => {
      await sql`alter table atividade_interface rename to atividade_interface_x`;
      try {
        const r = await app.inject({ method: "GET", url: "/api/status" });
        assert.equal(r.statusCode, 200);
        await new Promise((r2) => setTimeout(r2, 100));
      } finally {
        await sql`alter table atividade_interface_x rename to atividade_interface`;
      }
    });
  });

  describe("faixa de aviso do portal (avisos_portal)", () => {
    const desde = "2026-12-05T09:12:00-03:00";
    it("expõe mudanca_no_portal e portal_descontinuacao abertos, redigidos, e some quando resolvidos", async () => {
      assert.deepEqual((await get("/api/sincronizacao")).corpo.avisos_portal, [], "sem alertas do portal, sem faixa");
      await sql`insert into alertas (chave, tipo, detalhes) values
        ('mudanca:lista', 'mudanca_no_portal', ${sql.json({ rota: "lista", status: 404, codigo: "rota_removida", evidencia: "GET /api/_/v2/entregas devolveu 404 com Bearer abc.def-1 e Set-Cookie: rc_rt=zzz", desde })}),
        ('descontinuacao:lista', 'portal_descontinuacao', ${sql.json({ rota: "detalhe", sunset: "Sun, 31 Dec 2026 23:59:59 GMT" })}),
        ('mudanca:estranha', 'mudanca_no_portal', ${sql.json([1, 2])}),
        ('outro:alerta', 'contagem_divergente', '{}')`;
      const r = await app.inject({ method: "GET", url: "/api/sincronizacao" });
      assert.equal(r.statusCode, 200);
      assert.ok(!/Bearer abc|rc_rt=zzz/.test(r.body), "segredo vazou na faixa");
      const avisos = r.json().avisos_portal as Corpo[];
      assert.equal(avisos.length, 3, "o alerta de outro tipo não entra");
      assert.deepEqual(avisos.map((a) => a.tipo).sort(), ["mudanca_no_portal", "mudanca_no_portal", "portal_descontinuacao"]);
      assert.equal(avisos[2]!.tipo, "portal_descontinuacao", "mudança vem antes de descontinuação");
      const lista = avisos.find((a) => a.rota === "lista")!;
      assert.equal(lista.status, 404);
      assert.equal(lista.codigo, "rota_removida");
      assert.ok(lista.evidencia.includes("<REDIGIDO>"));
      assert.equal(lista.desde, new Date(desde).toISOString());
      const estranho = avisos.find((a) => a.rota === null && a.tipo === "mudanca_no_portal")!;
      assert.equal(estranho.evidencia, null);
      assert.ok(estranho.desde, "sem `desde` nos detalhes, usa o primeiro_em do alerta");
      const desc = avisos.find((a) => a.tipo === "portal_descontinuacao")!;
      assert.equal(desc.evidencia, "Sun, 31 Dec 2026 23:59:59 GMT");
      // Resolvido: a faixa some.
      await sql`update alertas set resolvido_em = now() where tipo in ('mudanca_no_portal', 'portal_descontinuacao')`;
      assert.deepEqual((await get("/api/sincronizacao")).corpo.avisos_portal, []);
      await sql`delete from alertas where chave in ('mudanca:lista', 'descontinuacao:lista', 'mudanca:estranha', 'outro:alerta')`;
    });
  });

  describe("faixa de aviso: falha técnica persistente de rota (saude_rotas)", () => {
    const falhas = async () => ((await get("/api/sincronizacao")).corpo.avisos_portal as Corpo[]).filter((a) => a.tipo === "falha_tecnica");
    const definir = (rota: string, estado: string, segundos: number, erro: string | null = null) =>
      sql`update saude_rotas set estado = ${estado}, desde = now() - make_interval(secs => ${segundos}), ultimo_erro = ${erro},
          ultimo_sucesso_em = now() - make_interval(secs => ${segundos + 30}), falhas_consecutivas = 4 where rota = ${rota}`;
    let original: Corpo[];
    before(async () => {
      original = await sql<Corpo[]>`select * from saude_rotas`;
    });
    after(async () => {
      for (const r of original) {
        await sql`update saude_rotas set estado = ${r.estado}, desde = ${r.desde}, ultimo_sucesso_em = ${r.ultimo_sucesso_em},
            ultima_falha_em = ${r.ultima_falha_em}, falhas_consecutivas = ${r.falhas_consecutivas}, ultimo_erro = ${r.ultimo_erro}, latencia_ms = ${r.latencia_ms}
          where rota = ${r.rota}`;
      }
    });

    it("só conta rota `falhando` há mais de 60 s; outros estados e falha recente não geram aviso", async () => {
      await definir("lista", "falhando", 30);
      assert.deepEqual(await falhas(), [], "falhando há 30 s: ainda não é persistente");
      await definir("lista", "falhando", 59);
      assert.deepEqual(await falhas(), [], "59 s");
      await definir("lista", "falhando", 61);
      assert.equal((await falhas()).length, 1, "61 s");
      for (const estado of ["ok", "lenta", "limitada", "desconhecido"]) {
        await definir("lista", estado, 600);
        assert.deepEqual(await falhas(), [], `estado ${estado} não é falha`);
      }
    });

    it("expõe rota, desde, último sucesso, último erro redigido e curto, e falhas consecutivas", async () => {
      const longo = "HTTP 500 " + "x".repeat(1000);
      await definir("detalhe", "falhando", 120, `${longo} Bearer segredo123 rc_rt=cookiesecreto`);
      const [f] = await falhas();
      assert.equal(f!.rota, "detalhe");
      assert.equal(f!.falhas_consecutivas, 4);
      assert.ok(Math.abs(Date.now() - Date.parse(f!.desde) - 120_000) < 5_000);
      assert.ok(Math.abs(Date.now() - Date.parse(f!.ultimo_sucesso_em) - 150_000) < 5_000);
      assert.ok(f!.ultimo_erro.startsWith("HTTP 500"));
      assert.ok(f!.ultimo_erro.length <= 301, "truncado");
      const r = await app.inject({ method: "GET", url: "/api/sincronizacao" });
      assert.ok(!/segredo123|cookiesecreto/.test(r.body));
      await definir("detalhe", "ok", 600);
    });

    it("cada rota, menos o painel; login e renovar saem separados para a interface combinar", async () => {
      for (const rota of ["login", "renovar", "conta", "lista", "detalhe", "painel"]) await definir(rota, "falhando", 120, "HTTP 500");
      const rotas = (await falhas()).map((f) => f.rota).sort();
      assert.deepEqual(rotas, ["conta", "detalhe", "lista", "login", "renovar"], "o painel não gera aviso");
      // Voltou a ok: a faixa some.
      await definir("lista", "ok", 600);
      assert.deepEqual((await falhas()).map((f) => f.rota).sort(), ["conta", "detalhe", "login", "renovar"]);
      for (const rota of ["login", "renovar", "conta", "detalhe", "painel"]) await definir(rota, "ok", 600);
      assert.deepEqual(await falhas(), []);
    });

    it("rota que nunca teve sucesso: ultimo_sucesso_em nulo", async () => {
      await definir("conta", "falhando", 120);
      await sql`update saude_rotas set ultimo_sucesso_em = null where rota = 'conta'`;
      const [f] = await falhas();
      assert.equal(f!.ultimo_sucesso_em, null);
      await definir("conta", "ok", 600);
    });
  });

  describe("banco indisponível", () => {
    it("responde 503 em JSON, não 500", async () => {
      const ruim = criarConexao("postgres://rotacerta:rotacerta@127.0.0.1:1/rotacerta", { connect_timeout: 2 });
      const appRuim = await criarApp(ruim);
      try {
        for (const url of ["/api/entregas", "/api/status", "/api/sincronizacao", "/api/entregas/RC1"]) {
          const r = await appRuim.inject({ method: "GET", url });
          assert.equal(r.statusCode, 503, url);
          assert.equal(r.json().erro, "banco_indisponivel");
        }
        const saude = await appRuim.inject({ method: "GET", url: "/api/saude" });
        assert.equal(saude.statusCode, 503);
        assert.deepEqual(saude.json(), { ok: false, banco: false });
      } finally {
        await appRuim.close();
        await ruim.end({ timeout: 1 });
      }
    });
  });

  describe("banco vazio (coletor ainda não rodou)", () => {
    it("lista, status e sincronização respondem 200 e vazios", async () => {
      await sql`truncate entregas, fila_detalhes, alertas restart identity cascade`;
      await sql`update estado_coletor set modo = 'iniciando', motivo_modo = null, painel_por_status = null, conta_estado = null, portal_url = null,
          fase_a_concluida = false, fase_a_offset = 0, fase_a_total_inicial = null, contadores = '{}' where id = 1`;
      const lista = await get("/api/entregas");
      assert.equal(lista.status, 200);
      assert.deepEqual(lista.corpo, { itens: [], pagina: 1, por_pagina: 20, total: 0, total_paginas: 0, atualizado_ate: null });
      const st = await get("/api/status");
      assert.deepEqual(st.corpo, { itens: [], total: 0, ausentes: 0 });
      const sinc = await get("/api/sincronizacao");
      assert.equal(sinc.status, 200);
      assert.equal(sinc.corpo.coletor.modo, "iniciando");
      assert.equal(sinc.corpo.carga.percentual, null);
      assert.equal(sinc.corpo.contagem.total_painel, null);
      assert.equal(sinc.corpo.rotas.length, 6);
      assert.equal(sinc.corpo.alertas.abertos, 0);
      assert.equal((await get("/api/entregas/RCQUALQUER")).status, 404);
    });

    it("sem a linha do estado do coletor também responde", async () => {
      await sql`delete from estado_coletor`;
      const sinc = await get("/api/sincronizacao");
      assert.equal(sinc.status, 200);
      assert.equal(sinc.corpo.coletor.modo, null);
      await sql`insert into estado_coletor (id) values (1)`;
    });
  });
});
