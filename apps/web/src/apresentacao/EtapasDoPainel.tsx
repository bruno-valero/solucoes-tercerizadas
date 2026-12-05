import type { PainelApi } from "@rotacerta/contratos/api";
import { STATUS_EM_TRANSITO } from "@rotacerta/contratos/constantes";
import type { FiltrosLista } from "../adaptadores/api.ts";
import { LinkDaLista } from "../componentes.tsx";
import { dataCivilSaoPaulo, formatarInteiro, rotuloStatus } from "../formato.ts";
import { abrirLista, CAMINHO_OCORRENCIAS, type CaminhoDaLista } from "../navegacao.ts";
import { Tooltip } from "./Tooltip.tsx";

const PRINCIPAIS = [...STATUS_EM_TRANSITO, "entregue"] as const;
const FRACAO = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });

export function EtapasDoPainel({ dados, dias, agora }: {
  dados: PainelApi["por_status"];
  dias: PainelApi["por_dia"];
  agora: number;
}) {
  const totais = new Map(dados.map(({ status, total }) => [status, total]));
  const etapas = STATUS_EM_TRANSITO.map((status) => ({ status, total: totais.get(status) ?? 0 }));
  const segmentos = etapas.filter(({ total }) => total > 0);
  const ativos = segmentos.reduce((soma, etapa) => soma + etapa.total, 0);
  const hoje = dias.find((dia) => dia.dia === dataCivilSaoPaulo(agora));
  const resumo: { nome: string; total: number | null; filtros?: Partial<FiltrosLista>; caminho?: CaminhoDaLista }[] = [
    { nome: "Entregues hoje", total: hoje?.entregues ?? null, filtros: { recorte: "entregues_hoje" } },
    { nome: "Com ocorrência", total: totais.get("ocorrencia") ?? 0, caminho: CAMINHO_OCORRENCIAS },
    { nome: "Devolvidas", total: totais.get("devolvida") ?? 0, filtros: { status: "devolvida" } },
    { nome: "Canceladas", total: totais.get("cancelada") ?? 0, filtros: { status: "cancelada" } },
  ];

  return (
    <section className="painel-bloco" aria-labelledby="painel-titulo-etapas">
      <h2 id="painel-titulo-etapas">Entregas por etapa</h2>
      <p className="painel-descricao-etapas">
        {ativos > 0 ? "A barra mostra como as entregas em andamento se distribuem por etapa." : "Nenhuma entrega nas etapas em andamento."}
      </p>
      {ativos > 0 && (
        <div className="painel-barra-segmentada" role="group" aria-label="Distribuição das entregas em andamento">
          {segmentos.map(({ status, total }, i) => (
            <span className={`painel-segmento-etapa etapa-${status}`} style={{ flexGrow: total }} key={status}>
              <Tooltip
                classe="painel-segmento-gatilho"
                rotulo={`${rotuloStatus(status)}, ver entregas`}
                onAcionar={() => abrirLista({ status })}
                posicao="acima"
                alinhamento={i === 0 ? "inicio" : i === segmentos.length - 1 ? "fim" : "centro"}
                conteudo={(
                  <span className={`painel-tooltip-metrica etapa-${status}`}>
                    <strong className="painel-tooltip-titulo">{rotuloStatus(status)}</strong>
                    <span className="painel-tooltip-etapa-total">
                      <strong className="painel-tooltip-valor">{formatarInteiro(total)}</strong>
                      {total === 1 ? " entrega" : " entregas"}
                    </span>
                    <span className="tooltip-secundario">{FRACAO.format(total / ativos)} das entregas em andamento</span>
                  </span>
                )}
              />
            </span>
          ))}
        </div>
      )}
      <dl className="painel-etapas-numeros">
        {PRINCIPAIS.map((status) => (
          <div className={`etapa-${status}`} key={status}>
            <dt><LinkDaLista filtros={{ status }}>{rotuloStatus(status)}</LinkDaLista></dt>
            <dd>{formatarInteiro(totais.get(status) ?? 0)}</dd>
          </div>
        ))}
      </dl>
      <dl className="painel-etapas-resumo">
        {resumo.map(({ nome, total, caminho, filtros }) => (
          <div key={nome} className={caminho === CAMINHO_OCORRENCIAS ? "painel-etapas-ocorrencia" : undefined}>
            <dt><LinkDaLista filtros={filtros} caminho={caminho}>{nome}</LinkDaLista></dt>
            <dd>{formatarInteiro(total)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
