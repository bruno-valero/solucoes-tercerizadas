/**
 * `GET /api/sincronizacao`: o retrato do coletor para a página "Sincronização".
 *
 * Lê só `estado_coletor`, `saude_rotas`, `fila_detalhes`, `alertas` e contagens de `entregas`.
 * NUNCA lê `sessao_portal`. De `estado_coletor.conta_estado` só sai uma lista fixa de campos
 * (o coletor já grava sem `envio_link`; a lista fixa é a segunda barreira). Todo texto livre
 * (erros, motivo, detalhes de alerta) passa por `seguranca.ts`; contadores só saem se numéricos.
 */
import type { Conexao } from "@rotacerta/banco";
import { FALHA_PERSISTENTE_SEGUNDOS, ROTAS_PORTAL, SincronizacaoApi, TIPOS_AVISO_PORTAL, type AlertaApi, type AvisoPortalApi } from "@rotacerta/contratos";
import type { FastifyPluginAsync } from "fastify";
import { validar } from "../erros.ts";
import { iso, isoOuNulo } from "../conversoes.ts";
import { contadoresNumericos, detalhesSeguros, redigirOuNulo, textoCurto } from "../seguranca.ts";

type LinhaEstado = {
  portal_url: string | null;
  modo: string;
  motivo_modo: string | null;
  fase_a_concluida: boolean;
  fase_a_offset: number;
  fase_a_total_inicial: number | null;
  fase_a_iniciada_em: Date | null;
  fase_a_complementar: boolean;
  marca_incremental: Date | null;
  ultimo_ciclo_em: Date | null;
  varredura_id: number;
  varredura_offset: number | null;
  varredura_iniciada_em: Date | null;
  varredura_teve_erro: boolean;
  ultima_reconciliacao_em: Date | null;
  conta_estado: unknown;
  painel_por_status: unknown;
  contagem_divergente_ciclos: number;
  contadores: unknown;
  atualizado_em: Date;
};

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function contaSegura(valor: unknown) {
  if (!ehObjeto(valor)) return null;
  return {
    nome_empresa: typeof valor.nome_empresa === "string" ? valor.nome_empresa : null,
    liberado: typeof valor.liberado === "boolean" ? valor.liberado : null,
    encerrado: typeof valor.encerrado === "boolean" ? valor.encerrado : null,
    fim_em: typeof valor.fim_em === "string" ? valor.fim_em : null,
  };
}

/** Contagem por status do painel: só números inteiros não negativos. */
function painelSeguro(valor: unknown): Record<string, number> | null {
  if (!ehObjeto(valor)) return null;
  const saida: Record<string, number> = {};
  for (const [status, n] of Object.entries(valor)) {
    if (typeof n === "number" && Number.isInteger(n) && n >= 0) saida[status] = n;
  }
  return saida;
}

/** Alerta de portal -> forma da API. Tolera `detalhes` de qualquer forma; textos redigidos e curtos. */
function avisoDoAlerta(a: { id: number; tipo: string; detalhes: unknown; primeiro_em: Date; ultimo_em: Date }): AvisoPortalApi {
  const d = detalhesSeguros(a.detalhes);
  const texto = (v: unknown) => (typeof v === "string" && v.trim() ? textoCurto(v) : null);
  const desde = typeof d.desde === "string" && !Number.isNaN(Date.parse(d.desde)) ? new Date(d.desde) : a.primeiro_em;
  return {
    id: a.id,
    tipo: a.tipo,
    rota: texto(d.rota),
    status: typeof d.status === "number" && Number.isInteger(d.status) ? d.status : null,
    codigo: texto(d.codigo),
    // Descontinuação costuma trazer o texto em `sunset`/`deprecation` em vez de `evidencia`.
    evidencia: texto(d.evidencia) ?? texto(d.sunset) ?? texto(d.deprecation),
    desde: desde.toISOString(),
    ultimo_em: iso(a.ultimo_em),
    ultimo_sucesso_em: null,
    ultimo_erro: null,
    falhas_consecutivas: null,
  };
}

/** Rota `falhando` há mais de 60 s -> aviso `falha_tecnica`. O erro vem de texto livre do coletor: redigido e curto. */
function avisoDeFalha(f: { rota: string; desde: Date; ultimo_sucesso_em: Date | null; ultimo_erro: string | null; falhas_consecutivas: number; agora: Date }): AvisoPortalApi {
  const erro = redigirOuNulo(f.ultimo_erro);
  return {
    id: 0, // não vem de alerta; a rota identifica o aviso
    tipo: "falha_tecnica",
    rota: f.rota,
    status: null,
    codigo: null,
    evidencia: null,
    desde: iso(f.desde),
    ultimo_em: iso(f.agora),
    ultimo_sucesso_em: isoOuNulo(f.ultimo_sucesso_em),
    ultimo_erro: erro === null ? null : textoCurto(erro),
    falhas_consecutivas: f.falhas_consecutivas,
  };
}

export function rotasSincronizacao(sql: Conexao): FastifyPluginAsync {
  return async (app) => {
    app.get("/api/sincronizacao", async () => {
      const [[estado], rotas, fila, porStatus, [totais], [alertasAbertos], alertas, esgotadas, ausentes, formato, avisos, falhas] = await Promise.all([
        sql<LinhaEstado[]>`select portal_url, modo, motivo_modo, fase_a_concluida, fase_a_offset, fase_a_total_inicial,
            fase_a_iniciada_em, fase_a_complementar, marca_incremental, ultimo_ciclo_em, varredura_id, varredura_offset,
            varredura_iniciada_em, varredura_teve_erro, ultima_reconciliacao_em, conta_estado, painel_por_status,
            contagem_divergente_ciclos, contadores, atualizado_em
          from estado_coletor where id = 1`,
        sql<
          {
            rota: string;
            estado: string;
            desde: Date;
            ultimo_sucesso_em: Date | null;
            ultima_falha_em: Date | null;
            falhas_consecutivas: number;
            ultimo_erro: string | null;
            latencia_ms: number | null;
          }[]
        >`select rota, estado, desde, ultimo_sucesso_em, ultima_falha_em, falhas_consecutivas, ultimo_erro, latencia_ms
          from saude_rotas`,
        sql<{ prioridade: number; estado: string; total: number }[]>`
          select prioridade, estado, count(*)::bigint as total from fila_detalhes group by prioridade, estado`,
        sql<{ status: string | null; total: number }[]>`
          select status, count(*)::bigint as total from entregas where not ausente_no_portal group by status`,
        sql<{ visiveis: number; ausentes: number; formato_inesperado: number; historicos_pendentes: number }[]>`
          select count(*) filter (where not ausente_no_portal)::bigint as visiveis,
                 count(*) filter (where ausente_no_portal)::bigint as ausentes,
                 count(*) filter (where formato_inesperado)::bigint as formato_inesperado,
                 count(*) filter (where historico_pendente and not ausente_no_portal)::bigint as historicos_pendentes
          from entregas`,
        sql<{ total: number }[]>`select count(*)::bigint as total from alertas where resolvido_em is null`,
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
          from alertas where resolvido_em is null order by ultimo_em desc limit 20`,
        sql<{ codigo_rastreio: string; tentativas: number; ultimo_erro: string | null }[]>`
          select codigo_rastreio, tentativas, ultimo_erro from fila_detalhes
          where estado = 'esgotada' order by solicitado_em desc limit 10`,
        sql<{ codigo_rastreio: string; ausente_desde: Date | null }[]>`
          select codigo_rastreio, ausente_desde from entregas where ausente_no_portal
          order by ausente_desde desc nulls last, codigo_rastreio limit 20`,
        sql<{ codigo_rastreio: string; campos_invalidos: string[] }[]>`
          select codigo_rastreio, campos_invalidos from entregas where formato_inesperado
          order by atualizado_em desc nulls last, codigo_rastreio limit 20`,
        sql<{ id: number; tipo: string; detalhes: unknown; primeiro_em: Date; ultimo_em: Date }[]>`
          select id, tipo, detalhes, primeiro_em, ultimo_em from alertas
          where resolvido_em is null and tipo = any(${sql.array([...TIPOS_AVISO_PORTAL])})
          order by (tipo = 'mudanca_no_portal') desc, ultimo_em desc limit 5`,
        // Falha persistente: rota `falhando` há mais de 60 s. O painel não entra (só afeta a conferência de contagens).
        sql<{ rota: string; desde: Date; ultimo_sucesso_em: Date | null; ultimo_erro: string | null; falhas_consecutivas: number; agora: Date }[]>`
          select rota, desde, ultimo_sucesso_em, ultimo_erro, falhas_consecutivas, now() as agora from saude_rotas
          where estado = 'falhando' and rota <> 'painel' and desde < now() - make_interval(secs => ${FALHA_PERSISTENTE_SEGUNDOS})
          order by desde`,
      ]);

      // Fila por prioridade.
      const prioridades = new Map<number, { prioridade: number; pendentes: number; esgotadas: number }>();
      for (const l of fila) {
        const p = prioridades.get(l.prioridade) ?? { prioridade: l.prioridade, pendentes: 0, esgotadas: 0 };
        if (l.estado === "esgotada") p.esgotadas += l.total;
        else p.pendentes += l.total;
        prioridades.set(l.prioridade, p);
      }
      const porPrioridade = [...prioridades.values()].sort((a, b) => a.prioridade - b.prioridade);

      // Contagem local × painel, por status (união dos dois lados).
      const painel = painelSeguro(estado?.painel_por_status);
      const local = new Map<string, number>();
      let semStatus = 0;
      for (const l of porStatus) {
        if (l.status === null) semStatus += l.total;
        else local.set(l.status, l.total);
      }
      const statusTodos = [...new Set([...local.keys(), ...Object.keys(painel ?? {})])].sort(
        (a, b) => (local.get(b) ?? 0) - (local.get(a) ?? 0) || a.localeCompare(b),
      );

      const totalFase = estado?.fase_a_total_inicial ?? null;
      const percentual =
        estado?.fase_a_concluida === true
          ? 100
          : totalFase && totalFase > 0
            ? Math.min(100, Math.round(((estado?.fase_a_offset ?? 0) / totalFase) * 1000) / 10)
            : null;

      const ordemRotas = new Map<string, number>(ROTAS_PORTAL.map((r, i) => [r, i]));

      return validar(SincronizacaoApi, {
        agora: new Date().toISOString(),
        coletor: {
          modo: estado?.modo ?? null,
          motivo_modo: redigirOuNulo(estado?.motivo_modo),
          portal_url: redigirOuNulo(estado?.portal_url),
          atualizado_em: isoOuNulo(estado?.atualizado_em),
          ultimo_ciclo_em: isoOuNulo(estado?.ultimo_ciclo_em),
        },
        carga: {
          concluida: estado?.fase_a_concluida ?? false,
          offset: estado?.fase_a_offset ?? 0,
          total_inicial: totalFase,
          iniciada_em: isoOuNulo(estado?.fase_a_iniciada_em),
          complementar: estado?.fase_a_complementar ?? false,
          percentual,
        },
        incremental: {
          marca: isoOuNulo(estado?.marca_incremental),
          ultimo_ciclo_em: isoOuNulo(estado?.ultimo_ciclo_em),
        },
        reconciliacao: {
          varredura_id: estado?.varredura_id ?? 0,
          varredura_offset: estado?.varredura_offset ?? null,
          varredura_iniciada_em: isoOuNulo(estado?.varredura_iniciada_em),
          varredura_teve_erro: estado?.varredura_teve_erro ?? false,
          ultima_em: isoOuNulo(estado?.ultima_reconciliacao_em),
        },
        conta: contaSegura(estado?.conta_estado),
        rotas: rotas
          .map((r) => ({
            rota: r.rota,
            estado: r.estado,
            desde: iso(r.desde),
            ultimo_sucesso_em: isoOuNulo(r.ultimo_sucesso_em),
            ultima_falha_em: isoOuNulo(r.ultima_falha_em),
            falhas_consecutivas: r.falhas_consecutivas,
            ultimo_erro: redigirOuNulo(r.ultimo_erro),
            latencia_ms: r.latencia_ms,
          }))
          .sort((a, b) => (ordemRotas.get(a.rota) ?? 99) - (ordemRotas.get(b.rota) ?? 99)),
        fila: {
          pendentes: porPrioridade.reduce((s, p) => s + p.pendentes, 0),
          esgotadas: porPrioridade.reduce((s, p) => s + p.esgotadas, 0),
          por_prioridade: porPrioridade,
          esgotadas_itens: esgotadas.map((e) => ({ ...e, ultimo_erro: redigirOuNulo(e.ultimo_erro) })),
        },
        historicos_pendentes: totais?.historicos_pendentes ?? 0,
        contagem: {
          itens: statusTodos.map((status) => ({
            status,
            local: local.get(status) ?? 0,
            painel: painel ? (painel[status] ?? 0) : null,
          })),
          sem_status: semStatus,
          total_local: totais?.visiveis ?? 0,
          total_painel: painel ? Object.values(painel).reduce((s, n) => s + n, 0) : null,
          divergente_ciclos: estado?.contagem_divergente_ciclos ?? 0,
        },
        entregas: {
          total: totais?.visiveis ?? 0,
          ausentes: totais?.ausentes ?? 0,
          formato_inesperado: totais?.formato_inesperado ?? 0,
          ausentes_itens: ausentes.map((a) => ({ codigo_rastreio: a.codigo_rastreio, ausente_desde: isoOuNulo(a.ausente_desde) })),
          formato_inesperado_itens: formato,
        },
        avisos_portal: [...avisos.map(avisoDoAlerta), ...falhas.map(avisoDeFalha)].slice(0, 12),
        alertas: {
          abertos: alertasAbertos?.total ?? 0,
          itens: alertas.map(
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
        },
        contadores: contadoresNumericos(estado?.contadores),
      });
    });
  };
}
