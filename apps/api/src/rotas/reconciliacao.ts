/**
 * Reconciliação (etapa 9): o estado da varredura que o coletor grava em `estado_coletor` e o
 * pedido de "reconciliar agora" que a API grava em `atividade_interface`.
 *
 * - `lerReconciliacao` monta o bloco `reconciliacao` de `GET /api/sincronizacao`; o
 *   `POST /api/reconciliar` devolve o mesmo bloco, então a interface atualiza o estado na hora.
 * - `POST /api/reconciliar` é a SEGUNDA escrita da API (a primeira é o pedido de histórico) e
 *   segue as mesmas proteções: recusa `Sec-Fetch-Site: cross-site` (403), exige
 *   `Content-Type: application/json` (415) e não regrava um pedido com menos de 30 s.
 *   Também não grava enquanto há varredura em andamento: um pedido feito no meio dela faria o
 *   coletor começar outra logo depois, e o pedido existe para o contrário (pedir quando não há).
 *   O coletor decide sozinho se começa: o pedido só vale se for mais novo que o início da
 *   última varredura, e a varredura tem a menor prioridade do escalonador (bom cliente).
 * - O resumo é jsonb do coletor: qualquer chave ausente ou de formato inesperado vira nulo.
 */
import type { Conexao } from "@rotacerta/banco";
import { PedidoReconciliacaoApi, ReconciliacaoApi, type ResumoReconciliacaoApi } from "@rotacerta/contratos";
import type { FastifyPluginAsync } from "fastify";
import { ErroHttp, validar } from "../erros.ts";
import { iso, isoOuNulo } from "../conversoes.ts";

/** Um pedido com menos que isto não é regravado (idempotência do clique). */
const JANELA_PEDIDO_S = 30;

/** Tudo anulável: sem a linha do coletor (ou antes da primeira varredura) o join traz nulos. */
type LinhaReconciliacao = {
  varredura_id: number | null;
  varredura_offset: number | null;
  varredura_iniciada_em: Date | null;
  varredura_teve_erro: boolean | null;
  ultima_reconciliacao_em: Date | null;
  varredura_etapa: string | null;
  varredura_total_inicial: number | null;
  varredura_passadas_complementares: number | null;
  ultima_reconciliacao_resumo: unknown;
  reconciliar_pedido_em: Date | null;
};

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const inteiroOuNulo = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
const numeroOuNulo = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const booleanoOuNulo = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

/**
 * `ultima_reconciliacao_resumo` -> forma da API. Aceita as chaves do coletor
 * (`entregas`, `divergencias`, `candidatas`, `ausentes_marcadas`, `painel_confere`, `duracao_s`)
 * e nomes alternativos óbvios; o que não for do tipo esperado vira nulo.
 */
export function resumoSeguro(valor: unknown): ResumoReconciliacaoApi | null {
  if (!ehObjeto(valor)) return null;
  const primeiro = (...chaves: string[]) => chaves.map((c) => valor[c]).find((v) => v !== undefined);
  const duracaoMs = numeroOuNulo(primeiro("duracao_ms"));
  return {
    entregas: inteiroOuNulo(primeiro("entregas", "entregas_lidas", "total")),
    divergencias: inteiroOuNulo(primeiro("divergencias", "divergências")),
    candidatas: inteiroOuNulo(primeiro("candidatas", "candidatas_a_ausente")),
    ausentes_marcadas: inteiroOuNulo(primeiro("ausentes_marcadas", "ausentes")),
    painel_confere: booleanoOuNulo(primeiro("painel_confere")),
    duracao_s: numeroOuNulo(primeiro("duracao_s")) ?? (duracaoMs === null ? null : Math.round(duracaoMs / 100) / 10),
  };
}

/** Linhas de `estado_coletor` e `atividade_interface` -> bloco `reconciliacao` da API. */
export function montarReconciliacao(l: LinhaReconciliacao | undefined) {
  const etapa = l?.varredura_etapa ?? null;
  const total = l?.varredura_total_inicial ?? null;
  const offset = l?.varredura_offset ?? null;
  const iniciada = l?.varredura_iniciada_em ?? null;
  const pedido = l?.reconciliar_pedido_em ?? null;

  let percentual: number | null = null;
  if (etapa !== null) {
    if (etapa === "lendo") {
      percentual = total && total > 0 ? Math.min(100, Math.round(((offset ?? 0) / total) * 1000) / 10) : null;
    } else {
      percentual = 100; // a leitura terminou; as etapas seguintes não têm progresso próprio
    }
  }

  return {
    varredura_id: l?.varredura_id ?? 0,
    varredura_offset: offset,
    varredura_iniciada_em: isoOuNulo(iniciada),
    varredura_teve_erro: l?.varredura_teve_erro ?? false,
    ultima_em: isoOuNulo(l?.ultima_reconciliacao_em),
    em_andamento: etapa !== null,
    etapa,
    total_inicial: total,
    passadas_complementares: l?.varredura_passadas_complementares ?? 0,
    percentual,
    pedido_em: isoOuNulo(pedido),
    pedido_pendente: pedido !== null && (iniciada === null || pedido.getTime() > iniciada.getTime()),
    resumo: resumoSeguro(l?.ultima_reconciliacao_resumo),
  };
}

/** Lê o estado da reconciliação. Funciona com o banco antes da primeira varredura (tudo nulo) e sem a linha do coletor. */
/** Conexão ou transação (a rota de sincronização lê dentro de uma fotografia). */
type Consulta = Conexao | Parameters<Extract<Parameters<Conexao["begin"]>[1], (...a: never[]) => unknown>>[0];

export async function lerReconciliacao(sql: Consulta) {
  const [linha] = await sql<LinhaReconciliacao[]>`
    select e.varredura_id, e.varredura_offset, e.varredura_iniciada_em, e.varredura_teve_erro,
           e.ultima_reconciliacao_em, e.varredura_etapa, e.varredura_total_inicial,
           e.varredura_passadas_complementares, e.ultima_reconciliacao_resumo, a.reconciliar_pedido_em
    from (select 1 as um) base
    left join estado_coletor e on e.id = 1
    left join atividade_interface a on a.id = 1`;
  return validar(ReconciliacaoApi, montarReconciliacao(linha));
}

export function rotasReconciliacao(sql: Conexao): FastifyPluginAsync {
  return async (app) => {
    /**
     * Grava `reconciliar_pedido_em = now()` num único comando: a condição (sem pedido nos
     * últimos 30 s e nenhuma varredura em andamento) é decidida pelo próprio banco, sem corrida
     * entre dois cliques ou duas instâncias da API. O `ON CONFLICT` cobre a linha única que a
     * migração 0002 já cria; o INSERT só existe para não depender disso.
     */
    app.post("/api/reconciliar", async (req) => {
      if (req.headers["sec-fetch-site"] === "cross-site") {
        throw new ErroHttp(403, "origem_nao_permitida", "Pedido de outra origem recusado.");
      }
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        throw new ErroHttp(415, "tipo_de_conteudo", "Use Content-Type: application/json.");
      }
      const gravados = await sql<{ reconciliar_pedido_em: Date }[]>`
        insert into atividade_interface (id, reconciliar_pedido_em) values (1, now())
        on conflict (id) do update set reconciliar_pedido_em = now()
        where (atividade_interface.reconciliar_pedido_em is null
               or atividade_interface.reconciliar_pedido_em < now() - make_interval(secs => ${JANELA_PEDIDO_S}))
          and not exists (select 1 from estado_coletor where id = 1 and varredura_etapa is not null)
        returning reconciliar_pedido_em`;
      const reconciliacao = await lerReconciliacao(sql);
      return validar(PedidoReconciliacaoApi, {
        registrado: gravados.length > 0,
        reconciliar_pedido_em: gravados[0] ? iso(gravados[0].reconciliar_pedido_em) : reconciliacao.pedido_em,
        reconciliacao,
      });
    });
  };
}
