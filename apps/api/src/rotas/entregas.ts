/** Rotas de entregas: lista, detalhe, pedido de atualização e status. */
import type { Conexao } from "@rotacerta/banco";
import {
  EntregaDetalheApi,
  ListaEntregasApi,
  ParametrosListaApi,
  ParametrosStatusApi,
  PedidoAtualizacaoApi,
  StatusApi,
  type AlertaApi,
  type EntregaItem,
  type OcorrenciaApi,
} from "@rotacerta/contratos";
import type { FastifyPluginAsync } from "fastify";
import { FUSO_ENTREGAS, STATUS_ABERTOS, STATUS_TRANSITO_LOCAL } from "../criteriosEntregas.ts";
import { ErroHttp, validar } from "../erros.ts";
import { iso, isoOuNulo, numeroOuNulo, textoOuNulo } from "../conversoes.ts";
import { detalhesSeguros } from "../seguranca.ts";

/**
 * Ordenações aceitas (as do portal). O texto SQL vem desta tabela, nunca do usuário.
 * Desempate pelo código: sem ele, entregas com a mesma data podem trocar de lugar entre
 * páginas e a paginação por offset repetiria ou pularia itens. NULLs (formato inesperado) no fim.
 */
const ORDEM_SQL = {
  "-criado_em": "criado_em desc nulls last, codigo_rastreio",
  "-atualizado_em": "atualizado_em desc nulls last, codigo_rastreio",
  atualizado_em: "atualizado_em asc nulls last, codigo_rastreio",
} as const;

/** Escapa `\`, `%` e `_` para a busca ser por texto literal dentro do ILIKE. */
function escaparLike(texto: string): string {
  return texto.replace(/[\\%_]/g, "\\$&");
}

/** `ultima_ocorrencia` (jsonb, como a lista informou) → forma da API. Tolera qualquer coisa. */
function ocorrenciaDoJson(valor: unknown): OcorrenciaApi | null {
  if (typeof valor !== "object" || valor === null || Array.isArray(valor)) return null;
  const o = valor as Record<string, unknown>;
  const quando = typeof o.ocorrido_em === "string" ? new Date(o.ocorrido_em) : null;
  return {
    tipo: textoOuNulo(o.tipo),
    descricao: textoOuNulo(o.descricao),
    local: textoOuNulo(o.local),
    ocorrido_em: quando && !Number.isNaN(quando.getTime()) ? quando.toISOString() : null,
  };
}

const COLUNAS_ITEM = `
  codigo_rastreio, nota_fiscal, pedido_cliente,
  destinatario_nome, destinatario_cidade, destinatario_uf, origem_cidade, origem_uf,
  status, previsao_entrega, entregue_em, criado_em, atualizado_em, ultima_ocorrencia,
  sincronizado_em, historico_pendente, formato_inesperado, ausente_no_portal`;

type LinhaItem = {
  codigo_rastreio: string;
  nota_fiscal: string | null;
  pedido_cliente: string | null;
  destinatario_nome: string | null;
  destinatario_cidade: string | null;
  destinatario_uf: string | null;
  origem_cidade: string | null;
  origem_uf: string | null;
  status: string | null;
  previsao_entrega: string | null;
  entregue_em: Date | null;
  criado_em: Date | null;
  atualizado_em: Date | null;
  ultima_ocorrencia: unknown;
  sincronizado_em: Date;
  historico_pendente: boolean;
  formato_inesperado: boolean;
  ausente_no_portal: boolean;
};

type LinhaDaLista = LinhaItem & { estado_fila_historico: EntregaItem["estado_fila_historico"] };

function montarItem(l: LinhaItem) {
  return {
    codigo_rastreio: l.codigo_rastreio,
    nota_fiscal: l.nota_fiscal,
    pedido_cliente: l.pedido_cliente,
    destinatario: { nome: l.destinatario_nome, cidade: l.destinatario_cidade, uf: l.destinatario_uf },
    origem: { cidade: l.origem_cidade, uf: l.origem_uf },
    status: l.status,
    previsao_entrega: l.previsao_entrega,
    entregue_em: isoOuNulo(l.entregue_em),
    criado_em: isoOuNulo(l.criado_em),
    atualizado_em: isoOuNulo(l.atualizado_em),
    ultima_ocorrencia: ocorrenciaDoJson(l.ultima_ocorrencia),
    sincronizado_em: iso(l.sincronizado_em),
    historico_pendente: l.historico_pendente,
    formato_inesperado: l.formato_inesperado,
    ausente_no_portal: l.ausente_no_portal,
  };
}

export function rotasEntregas(sql: Conexao): FastifyPluginAsync {
  return async (app) => {
    app.get("/api/entregas", async (req) => {
      const analise = ParametrosListaApi.safeParse(req.query);
      if (!analise.success) {
        throw new ErroHttp(400, "parametros_invalidos", analise.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      }
      const p = analise.data;

      const hoje = sql`date_trunc('day', now() at time zone ${FUSO_ENTREGAS})`;
      const recortes = {
        em_transito: () => sql`and status = any(${sql.array(STATUS_TRANSITO_LOCAL)})`,
        atrasadas: () => sql`and status = any(${sql.array(STATUS_ABERTOS)}) and previsao_entrega < ${hoje}::date`,
        entregues_hoje: () => sql`and entregue_em between (${hoje} at time zone ${FUSO_ENTREGAS}) and now()`,
      };
      const filtros = [
        p.incluir_ausentes ? sql`` : sql`and not ausente_no_portal`,
        p.status ? sql`and status = ${p.status}` : sql``,
        p.recorte ? recortes[p.recorte]() : sql``,
        p.uf_destino ? sql`and destinatario_uf = ${p.uf_destino}` : sql``,
        p.atualizado_desde ? sql`and atualizado_em >= (${p.atualizado_desde}::text::timestamp at time zone ${FUSO_ENTREGAS})` : sql``,
        p.busca
          ? (() => {
              const padrao = `%${escaparLike(p.busca)}%`;
              return sql`and (codigo_rastreio ilike ${padrao} or nota_fiscal ilike ${padrao}
                or pedido_cliente ilike ${padrao} or destinatario_nome ilike ${padrao})`;
            })()
          : sql``,
      ];
      const onde = filtros.reduce((acc, f) => sql`${acc} ${f}`, sql`where true`);
      const ordem = sql.unsafe(ORDEM_SQL[p.ordenar]);
      const deslocamento = (p.pagina - 1) * p.por_pagina;

      // Lista, total e marca na MESMA fotografia do banco: sem isso, uma gravação do coletor entre
      // as consultas faria `total` e `itens` discordarem, e `atualizado_ate` não corresponderia à lista.
      const [linhas, [contagem], [marca]] = await sql.begin("isolation level repeatable read read only", async (tx) => [
        await tx<LinhaDaLista[]>`select ${tx.unsafe(COLUNAS_ITEM)},
          (select f.estado from fila_detalhes f where f.codigo_rastreio = entregas.codigo_rastreio) as estado_fila_historico
          from entregas ${onde}
          order by ${ordem} limit ${p.por_pagina} offset ${deslocamento}`,
        await tx<{ total: number }[]>`select count(*)::bigint as total from entregas ${onde}`,
        await tx<{ marca: Date | null }[]>`select max(sincronizado_em) as marca from entregas`,
      ]);
      const total = contagem?.total ?? 0;

      return validar(ListaEntregasApi, {
        itens: linhas.map((linha) => ({ ...montarItem(linha), estado_fila_historico: linha.estado_fila_historico })),
        pagina: p.pagina,
        por_pagina: p.por_pagina,
        total,
        total_paginas: Math.ceil(total / p.por_pagina),
        atualizado_ate: isoOuNulo(marca?.marca ?? null),
      });
    });

    app.get<{ Params: { codigo: string } }>("/api/entregas/:codigo", async (req) => {
      const codigo = req.params.codigo;
      // Uma fotografia só (repeatable read): a entrega, o histórico, os alertas e a fila do mesmo
      // instante. Sem isso, uma gravação do coletor entre as leituras mostraria o status novo com o
      // histórico velho até a próxima consulta.
      const { linha, ocorrencias, alertas, pedidoFila } = await sql.begin("isolation level repeatable read read only", async (tx) => {
        const [linha] = await tx<
          (LinhaItem & {
            peso_kg: string | null;
            volumes: number | null;
            valor_mercadoria: string | null;
            valor_frete: string | null;
            campos_invalidos: string[];
            ausente_desde: Date | null;
            historico_ate: Date | null;
            historico_sincronizado_em: Date | null;
            visto_em: Date;
          })[]
        >`select ${sql.unsafe(COLUNAS_ITEM)}, peso_kg, volumes, valor_mercadoria, valor_frete,
            campos_invalidos, ausente_desde, historico_ate, historico_sincronizado_em, visto_em
          from entregas where codigo_rastreio = ${codigo}`;
        if (!linha) throw new ErroHttp(404, "nao_encontrado", `Entrega ${codigo} não encontrada.`);

        const [ocorrencias, alertas, [pedidoFila]] = await Promise.all([
          tx<{ seq: number; tipo: string | null; descricao: string | null; local: string | null; ocorrido_em: Date | null }[]>`
            select seq, tipo, descricao, local, ocorrido_em from ocorrencias
            where codigo_rastreio = ${codigo} order by seq`,
          tx<
            {
              id: number;
              chave: string;
              tipo: string;
              codigo_rastreio: string | null;
              detalhes: Record<string, unknown>;
              contagem: number;
              primeiro_em: Date;
              ultimo_em: Date;
            }[]
          >`select id, chave, tipo, codigo_rastreio, detalhes, contagem, primeiro_em, ultimo_em
            from alertas where codigo_rastreio = ${codigo} and resolvido_em is null order by ultimo_em desc`,
          tx<{ prioridade: number; estado: "pendente" | "esgotada"; tentativas: number; proxima_tentativa_em: Date }[]>`
            select prioridade, estado, tentativas, proxima_tentativa_em from fila_detalhes where codigo_rastreio = ${codigo}`,
        ]);
        return { linha, ocorrencias, alertas, pedidoFila };
      });

      return validar(EntregaDetalheApi, {
        ...montarItem(linha),
        peso_kg: numeroOuNulo(linha.peso_kg),
        volumes: linha.volumes,
        valor_mercadoria: numeroOuNulo(linha.valor_mercadoria),
        valor_frete: numeroOuNulo(linha.valor_frete),
        campos_invalidos: linha.campos_invalidos,
        ausente_desde: isoOuNulo(linha.ausente_desde),
        historico_ate: isoOuNulo(linha.historico_ate),
        historico_sincronizado_em: isoOuNulo(linha.historico_sincronizado_em),
        visto_em: iso(linha.visto_em),
        ocorrencias: ocorrencias.map((o) => ({
          seq: o.seq,
          tipo: o.tipo,
          descricao: o.descricao,
          local: o.local,
          ocorrido_em: isoOuNulo(o.ocorrido_em),
        })),
        alertas: alertas.map(
          (a): AlertaApi => ({
            id: a.id,
            chave: a.chave,
            tipo: a.tipo,
            codigo_rastreio: a.codigo_rastreio,
            detalhes: detalhesSeguros(a.detalhes),
            contagem: a.contagem,
            primeiro_em: iso(a.primeiro_em),
            ultimo_em: iso(a.ultimo_em),
          }),
        ),
        fila: pedidoFila ? { ...pedidoFila, proxima_tentativa_em: iso(pedidoFila.proxima_tentativa_em) } : null,
      });
    });

    /**
     * Uma das duas escritas da API (a outra é `POST /api/reconciliar`): pede o detalhe da entrega com prioridade máxima. A regra é a mesma
     * do coletor (`docs/plano/sincronizacao.md`): um pedido repetido só eleva a prioridade e
     * incrementa a versão; uma linha `esgotada` volta a `pendente`, sem tentativas, para já.
     *
     * Cuidados:
     * - Um único comando (INSERT ... SELECT ... ON CONFLICT): sem corrida entre checar e gravar,
     *   e `SELECT ... FROM entregas` faz um código inexistente não inserir nada (404).
     * - Pedido repetido em menos de 10 s (a linha já é `pendente`, prioridade 0): não mexe em
     *   `versao` nem em `solicitado_em`. Sem isso, cliques repetidos mandariam o coletor
     *   rebuscar a mesma entrega em vez de só atender o pedido já feito.
     * - O backoff de uma linha `pendente` NÃO é furado: se o portal falhou para essa entrega,
     *   `proxima_tentativa_em` fica no futuro (furá-lo seria ser mau cliente). A resposta informa
     *   a hora, e a interface diz que o portal falhou, em vez de culpar o coletor.
     * - Ao virar prioridade 0, `ordem = 0`: dentro da prioridade 0 vale a ordem de chegada.
     * - Defesa contra CSRF: recusa `Sec-Fetch-Site: cross-site` (403) e exige
     *   `Content-Type: application/json` (415), o que obriga o navegador a um preflight.
     * No `DO UPDATE`, todo `fila_detalhes.x` à direita é o valor ANTES da atualização.
     */
    app.post<{ Params: { codigo: string } }>("/api/entregas/:codigo/atualizar", async (req) => {
      if (req.headers["sec-fetch-site"] === "cross-site") {
        throw new ErroHttp(403, "origem_nao_permitida", "Pedido de outra origem recusado.");
      }
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        throw new ErroHttp(415, "tipo_de_conteudo", "Use Content-Type: application/json.");
      }
      const codigo = req.params.codigo;
      const [pedido] = await sql<
        {
          codigo_rastreio: string;
          prioridade: number;
          estado: "pendente" | "esgotada";
          versao: number;
          solicitado_em: Date;
          tentativas: number;
          proxima_tentativa_em: Date;
        }[]
      >`
        insert into fila_detalhes (codigo_rastreio, prioridade, ordem, motivo, estado, versao, solicitado_em, tentativas, proxima_tentativa_em)
        select codigo_rastreio, 0, 0, 'interface', 'pendente', 1, now(), 0, now()
        from entregas where codigo_rastreio = ${codigo}
        on conflict (codigo_rastreio) do update set
          prioridade = least(fila_detalhes.prioridade, 0),
          ordem = case when fila_detalhes.prioridade > 0 then 0 else fila_detalhes.ordem end,
          versao = case when fila_detalhes.estado = 'pendente' and fila_detalhes.prioridade = 0
                          and fila_detalhes.solicitado_em > now() - interval '10 seconds'
                        then fila_detalhes.versao else fila_detalhes.versao + 1 end,
          motivo = 'interface',
          solicitado_em = case when fila_detalhes.estado = 'pendente' and fila_detalhes.prioridade = 0
                                 and fila_detalhes.solicitado_em > now() - interval '10 seconds'
                               then fila_detalhes.solicitado_em else now() end,
          estado = 'pendente',
          tentativas = case when fila_detalhes.estado = 'esgotada' then 0 else fila_detalhes.tentativas end,
          proxima_tentativa_em = case when fila_detalhes.estado = 'esgotada' then now() else fila_detalhes.proxima_tentativa_em end
        returning codigo_rastreio, prioridade, estado, versao, solicitado_em, tentativas, proxima_tentativa_em`;
      if (!pedido) throw new ErroHttp(404, "nao_encontrado", `Entrega ${codigo} não encontrada.`);
      return validar(PedidoAtualizacaoApi, {
        ...pedido,
        solicitado_em: iso(pedido.solicitado_em),
        proxima_tentativa_em: iso(pedido.proxima_tentativa_em),
      });
    });

    /**
     * Os status que existem no banco, para o filtro da interface (não há lista fixa). Com
     * `incluir_ausentes=true` as ausentes entram nas contagens, como na lista; `ausentes` é sempre
     * o total delas.
     */
    app.get("/api/status", async (req) => {
      const analise = ParametrosStatusApi.safeParse(req.query);
      if (!analise.success) throw new ErroHttp(400, "parametros_invalidos", "incluir_ausentes inválido.");
      const filtro = analise.data.incluir_ausentes ? sql`true` : sql`not ausente_no_portal`;
      const [linhas, [totais]] = await sql.begin("isolation level repeatable read read only", async (tx) => [
        await tx<{ status: string; total: number }[]>`
          select status, count(*)::bigint as total from entregas
          where ${filtro} and status is not null
          group by status order by total desc, status`,
        await tx<{ contadas: number; ausentes: number }[]>`
          select count(*) filter (where ${filtro})::bigint as contadas,
                 count(*) filter (where ausente_no_portal)::bigint as ausentes
          from entregas`,
      ]);
      return validar(StatusApi, {
        itens: linhas,
        total: totais?.contadas ?? 0,
        ausentes: totais?.ausentes ?? 0,
      });
    });
  };
}
