/**
 * Testes da API contra um Postgres de teste semeado.
 *
 * Precisam de DATABASE_URL_TESTE (banco com as migrações aplicadas); sem ela, são pulados.
 * ATENÇÃO: o semeador APAGA entregas, ocorrências, fila e alertas desse banco. Nunca aponte
 * para um banco com dados que importam. Tudo fica num arquivo só porque os testes compartilham
 * o banco (o `node --test` roda arquivos em paralelo).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { criarConexao, type Conexao } from "@rotacerta/banco";
import type { FastifyInstance } from "fastify";
import { criarApp } from "../src/app.ts";
import { semear } from "../scripts/semear.ts";

const URL_TESTE = process.env.DATABASE_URL_TESTE;

type Corpo = Record<string, any>;

describe("API (banco de teste)", { skip: URL_TESTE ? false : "DATABASE_URL_TESTE não definida" }, () => {
  let sql: Conexao;
  let app: FastifyInstance;
  let casos: Awaited<ReturnType<typeof semear>>["casos"];

  const get = async (url: string): Promise<{ status: number; corpo: Corpo }> => {
    const r = await app.inject({ method: "GET", url });
    return { status: r.statusCode, corpo: r.json() };
  };
  const post = async (url: string): Promise<{ status: number; corpo: Corpo }> => {
    const r = await app.inject({ method: "POST", url });
    return { status: r.statusCode, corpo: r.json() };
  };
  const contar = async (onde: string) => {
    const [l] = await sql.unsafe<{ n: number }[]>(`select count(*)::bigint as n from entregas where ${onde}`);
    return l!.n;
  };

  before(async () => {
    sql = criarConexao(URL_TESTE);
    try {
      casos = (await semear(sql, { total: 300, semente: 7 })).casos;
      app = await criarApp(sql);
    } catch (erro) {
      await sql.end({ timeout: 1 });
      throw erro;
    }
  });
  after(async () => {
    await app.close();
    await sql.end({ timeout: 5 });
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

    it("itens trazem os avisos e a última ocorrência", async () => {
      const { corpo } = await get("/api/entregas?por_pagina=100&incluir_ausentes=true&ordenar=-criado_em");
      const pendente = corpo.itens.find((i: Corpo) => i.codigo_rastreio === casos.historico_pendente[0]);
      assert.equal(pendente.historico_pendente, true);
      assert.ok(pendente.ultima_ocorrencia.tipo);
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

    it("pede o detalhe com prioridade 0 e é idempotente (uma linha, versão sobe)", async () => {
      const codigo = casos.historico_pendente[4]!;
      assert.equal(await fila(codigo), undefined);
      const antes = await contar("true");
      const um = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(um.status, 200);
      assert.equal(um.corpo.prioridade, 0);
      assert.equal(um.corpo.estado, "pendente");
      assert.equal(um.corpo.versao, 1);
      const dois = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(dois.corpo.versao, 2);
      const [{ n }] = await sql<{ n: number }[]>`select count(*)::bigint as n from fila_detalhes where codigo_rastreio = ${codigo}`;
      assert.equal(n, 1);
      const linha = await fila(codigo);
      assert.equal(linha!.prioridade, 0);
      assert.equal(linha!.motivo, "interface");
      assert.equal(await contar("true"), antes, "a API não altera entregas");
    });

    it("eleva a prioridade de um pedido que já estava na fila (3 -> 0)", async () => {
      const [{ codigo_rastreio: codigo }] = await sql<{ codigo_rastreio: string }[]>`
        select codigo_rastreio from fila_detalhes where prioridade = 3 limit 1`;
      const r = await post(`/api/entregas/${codigo}/atualizar`);
      assert.equal(r.corpo.prioridade, 0);
      assert.equal((await fila(codigo!))!.prioridade, 0);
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
      assert.equal(sinc.contadores.ok, true);
      assert.equal("token_novo" in sinc.contadores, false);
      await sql`update sessao_portal set cookie_rt = null, access_token = null, expira_em = null`;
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
