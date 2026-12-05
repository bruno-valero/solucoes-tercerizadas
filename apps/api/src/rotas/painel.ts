import type { Conexao } from "@rotacerta/banco";
import { PainelApi, UFS } from "@rotacerta/contratos";
import type { FastifyPluginAsync } from "fastify";
import { iso, isoOuNulo } from "../conversoes.ts";
import { validar } from "../erros.ts";
import { FUSO_ENTREGAS as FUSO, STATUS_ABERTOS, STATUS_TRANSITO_LOCAL } from "../criteriosEntregas.ts";

type IndicadoresEntregues = {
  no_prazo: number;
  com_previsao: number;
  com_coleta: number;
  elegiveis: number;
  horas: number | null;
};
type IndicadoresAbertas = { em_transito: number; atrasadas: number; transito_sem_uf: number };
type LinhaUf = Omit<PainelApi["por_uf"][number], "ultima_mudanca_em"> & { ultima_mudanca_em: Date | null };
type LinhaRecente = Omit<PainelApi["recentes"][number], "atualizado_em" | "sincronizado_em"> & {
  atualizado_em: Date;
  sincronizado_em: Date;
};

export function rotasPainel(sql: Conexao): FastifyPluginAsync {
  return async (app) => {
    app.get("/api/painel", async () => {
      // Uma fotografia da base e o mesmo now() para todas as consultas, mesmo com o coletor ativo.
      const [[abertas], [entregues], porUf, porStatus, porDia, recentes] =
        await sql.begin("isolation level repeatable read read only", (tx) => {
          const hoje = tx`(now() at time zone ${FUSO})::date`;
          const emTransito = tx`status = any(${tx.array(STATUS_TRANSITO_LOCAL)})`;
          const ufValida = tx`destinatario_uf = any(${tx.array(UFS)})`;

          return Promise.all([
            tx<IndicadoresAbertas[]>`
              select count(*) filter (where ${emTransito}) as em_transito,
                count(*) filter (where status = any(${tx.array(STATUS_ABERTOS)}) and previsao_entrega < ${hoje}) as atrasadas,
                count(*) filter (where ${emTransito} and (${ufValida}) is not true) as transito_sem_uf
              from entregas where not ausente_no_portal`,
            tx<IndicadoresEntregues[]>`
              select count(*) filter (where (e.entregue_em at time zone ${FUSO})::date <= e.previsao_entrega) as no_prazo,
                count(e.previsao_entrega) as com_previsao,
                count(c.coleta_em) as com_coleta,
                count(*) as elegiveis,
                avg(extract(epoch from (e.entregue_em - c.coleta_em)) / 3600)::float8 as horas
              from entregas e
              left join lateral (
                select min(o.ocorrido_em) as coleta_em
                from ocorrencias o
                where o.codigo_rastreio = e.codigo_rastreio and o.tipo = 'coleta_realizada'
                  and not e.historico_pendente and o.ocorrido_em <= e.entregue_em
              ) c on true
              where not e.ausente_no_portal and e.status = 'entregue'
                and e.entregue_em between ((${hoje} - 29)::timestamp at time zone ${FUSO}) and now()`,
            tx<LinhaUf[]>`
              select destinatario_uf as uf, count(*) filter (where ${emTransito}) as em_transito,
                max(atualizado_em) filter (where atualizado_em <= now()) as ultima_mudanca_em
              from entregas where not ausente_no_portal and ${ufValida}
              group by destinatario_uf order by destinatario_uf`,
            tx<PainelApi["por_status"]>`
              select status, count(*) as total from entregas where not ausente_no_portal
              group by status order by total desc, status nulls last`,
            tx<PainelApi["por_dia"]>`
              with janela as (
                select ${hoje} as hoje, ((${hoje} - 13)::timestamp at time zone ${FUSO}) as desde
              ), despachos as (
                -- Agrupa antes de recortar a janela para nunca contar uma segunda saída como despacho inicial.
                select min(o.ocorrido_em) as primeiro_em
                from ocorrencias o join entregas e on e.codigo_rastreio = o.codigo_rastreio
                where not e.ausente_no_portal and o.tipo = 'saida_filial' and o.ocorrido_em <= now()
                group by o.codigo_rastreio
              ), eventos as (
                select (criado_em at time zone ${FUSO})::date as dia, 'criada' as tipo
                from entregas cross join janela
                where not ausente_no_portal and criado_em between desde and now()
                union all
                select (primeiro_em at time zone ${FUSO})::date, 'despachada'
                from despachos cross join janela
                where primeiro_em >= desde
                union all
                select (entregue_em at time zone ${FUSO})::date, 'entregue'
                from entregas cross join janela
                where not ausente_no_portal and entregue_em between desde and now()
              ), totais as (
                select dia,
                  count(*) filter (where tipo = 'criada') as criadas,
                  count(*) filter (where tipo = 'despachada') as despachadas,
                  count(*) filter (where tipo = 'entregue') as entregues
                from eventos group by dia
              )
              select janela.hoje - dias.atras as dia, coalesce(totais.criadas, 0) as criadas,
                coalesce(totais.despachadas, 0) as despachadas, coalesce(totais.entregues, 0) as entregues
              from janela cross join generate_series(13, 0, -1) as dias(atras)
              left join totais on totais.dia = janela.hoje - dias.atras
              order by dia`,
            tx<LinhaRecente[]>`
              select e.codigo_rastreio, e.destinatario_nome, e.destinatario_cidade, e.destinatario_uf,
                e.status, e.previsao_entrega, e.atualizado_em, e.sincronizado_em, e.historico_pendente,
                f.estado as estado_fila_historico
              from entregas e left join fila_detalhes f on f.codigo_rastreio = e.codigo_rastreio
              where not e.ausente_no_portal and e.atualizado_em <= now()
              order by e.atualizado_em desc, e.codigo_rastreio limit 8`,
          ]);
        });

      return validar(PainelApi, {
        indicadores: {
          pontualidade: { no_prazo: entregues!.no_prazo, avaliadas: entregues!.com_previsao },
          em_transito: abertas!.em_transito,
          atrasadas: abertas!.atrasadas,
          tempo_medio: { horas: entregues!.horas, avaliadas: entregues!.com_coleta, elegiveis: entregues!.elegiveis },
        },
        por_uf: porUf.map((l) => ({ ...l, ultima_mudanca_em: isoOuNulo(l.ultima_mudanca_em) })),
        transito_sem_uf: abertas!.transito_sem_uf,
        por_status: porStatus,
        por_dia: porDia,
        recentes: recentes.map((l) => ({
          ...l, atualizado_em: iso(l.atualizado_em), sincronizado_em: iso(l.sincronizado_em),
        })),
      });
    });
  };
}
