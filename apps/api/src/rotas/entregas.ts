/** Rotas de entregas: lista, detalhe, pedido de atualização e status. */
import type { Conexao } from "@rotacerta/banco";
import {
  EntregaDetalheApi,
  ListaEntregasApi,
  ParametrosListaApi,
  PedidoAtualizacaoApi,
  StatusApi,
  type AlertaApi,
  type OcorrenciaApi,
} from "@rotacerta/contratos";
import type { FastifyPluginAsync } from "fastify";
import { ErroHttp, validar } from "../erros.ts";
import { iso, isoOuNulo, numeroOuNulo, textoOuNulo } from "../conversoes.ts";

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

      const filtros = [
        p.incluir_ausentes ? sql`` : sql`and not ausente_no_portal`,
        p.status ? sql`and status = ${p.status}` : sql``,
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

      const [linhas, [contagem], [marca]] = await Promise.all([
        sql<LinhaItem[]>`select ${sql.unsafe(COLUNAS_ITEM)} from entregas ${onde}
          order by ${ordem} limit ${p.por_pagina} offset ${deslocamento}`,
        sql<{ total: number }[]>`select count(*)::bigint as total from entregas ${onde}`,
        sql<{ marca: Date | null }[]>`select max(sincronizado_em) as marca from entregas`,
      ]);
      const total = contagem?.total ?? 0;

      return validar(ListaEntregasApi, {
        itens: linhas.map(montarItem),
        pagina: p.pagina,
        por_pagina: p.por_pagina,
        total,
        total_paginas: Math.ceil(total / p.por_pagina),
        atualizado_ate: isoOuNulo(marca?.marca ?? null),
      });
    });

    app.get<{ Params: { codigo: string } }>("/api/entregas/:codigo", async (req) => {
      const codigo = req.params.codigo;
      const [linha] = await sql<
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

      const [ocorrencias, alertas] = await Promise.all([
        sql<{ seq: number; tipo: string | null; descricao: string | null; local: string | null; ocorrido_em: Date | null }[]>`
          select seq, tipo, descricao, local, ocorrido_em from ocorrencias
          where codigo_rastreio = ${codigo} order by seq`,
        sql<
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
      ]);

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
            detalhes: a.detalhes,
            contagem: a.contagem,
            primeiro_em: iso(a.primeiro_em),
            ultimo_em: iso(a.ultimo_em),
          }),
        ),
      });
    });

    /**
     * A ÚNICA escrita da API: pede o detalhe da entrega com prioridade máxima. A regra é a mesma
     * do coletor (`docs/plano/sincronizacao.md`): um pedido repetido só eleva a prioridade e
     * incrementa a versão; uma linha `esgotada` volta a `pendente`, sem tentativas, para já.
     * É um único comando (INSERT ... SELECT ... ON CONFLICT): sem corrida entre checar e gravar,
     * e `SELECT ... FROM entregas` faz um código inexistente não inserir nada (404).
     * No `DO UPDATE`, todo `fila_detalhes.x` à direita é o valor ANTES da atualização.
     */
    app.post<{ Params: { codigo: string } }>("/api/entregas/:codigo/atualizar", async (req) => {
      const codigo = req.params.codigo;
      const [pedido] = await sql<
        { codigo_rastreio: string; prioridade: number; estado: "pendente" | "esgotada"; versao: number; solicitado_em: Date }[]
      >`
        insert into fila_detalhes (codigo_rastreio, prioridade, ordem, motivo, estado, versao, solicitado_em, tentativas, proxima_tentativa_em)
        select codigo_rastreio, 0, 0, 'interface', 'pendente', 1, now(), 0, now()
        from entregas where codigo_rastreio = ${codigo}
        on conflict (codigo_rastreio) do update set
          prioridade = least(fila_detalhes.prioridade, 0),
          versao = fila_detalhes.versao + 1,
          motivo = 'interface',
          solicitado_em = now(),
          estado = 'pendente',
          tentativas = case when fila_detalhes.estado = 'esgotada' then 0 else fila_detalhes.tentativas end,
          proxima_tentativa_em = case when fila_detalhes.estado = 'esgotada' then now() else fila_detalhes.proxima_tentativa_em end
        returning codigo_rastreio, prioridade, estado, versao, solicitado_em`;
      if (!pedido) throw new ErroHttp(404, "nao_encontrado", `Entrega ${codigo} não encontrada.`);
      return validar(PedidoAtualizacaoApi, { ...pedido, solicitado_em: iso(pedido.solicitado_em) });
    });

    /** Os status que existem no banco, para o filtro da interface (não há lista fixa). */
    app.get("/api/status", async () => {
      const [linhas, [totais]] = await Promise.all([
        sql<{ status: string; total: number }[]>`
          select status, count(*)::bigint as total from entregas
          where not ausente_no_portal and status is not null
          group by status order by total desc, status`,
        sql<{ visiveis: number; ausentes: number }[]>`
          select count(*) filter (where not ausente_no_portal)::bigint as visiveis,
                 count(*) filter (where ausente_no_portal)::bigint as ausentes
          from entregas`,
      ]);
      return validar(StatusApi, {
        itens: linhas,
        total: totais?.visiveis ?? 0,
        ausentes: totais?.ausentes ?? 0,
      });
    });
  };
}
