import type { EntregaDetalheApi, OcorrenciaApi } from "@rotacerta/contratos/api";
import { formatarDataHora, haQuanto } from "../formato.ts";
import { estadoDoHistorico, mesmaOcorrencia, type ContextoDoHistorico } from "../logica.ts";
import { IconeDoDetalhe, type NomeIconeDoDetalhe } from "./IconeDoDetalhe.tsx";
import { OrigemDoDado } from "./OrigemDoDado.tsx";
import { Tooltip } from "./Tooltip.tsx";

const EVENTOS = new Map<string, { rotulo: string; icone: NomeIconeDoDetalhe }>([
  ["entrega_registrada", { rotulo: "Entrega registrada", icone: "caixa" }],
  ["coleta_realizada", { rotulo: "Coleta realizada", icone: "caixa" }],
  ["saida_filial", { rotulo: "Saída da filial", icone: "transito" }],
  ["saiu_para_entrega", { rotulo: "Saiu para entrega", icone: "transito" }],
  ["nova_tentativa", { rotulo: "Nova tentativa", icone: "relogio" }],
  ["entrega_realizada", { rotulo: "Entrega realizada", icone: "check" }],
  ["atraso_transferencia", { rotulo: "Atraso na transferência", icone: "alerta" }],
  ["avaria", { rotulo: "Avaria", icone: "alerta" }],
  ["devolucao", { rotulo: "Devolução", icone: "alerta" }],
  ["cancelamento", { rotulo: "Cancelamento", icone: "alerta" }],
  ["destinatario_ausente", { rotulo: "Destinatário ausente", icone: "alerta" }],
  ["endereco_nao_localizado", { rotulo: "Endereço não localizado", icone: "alerta" }],
]);

export function HistoricoDaEntrega({ entrega, contexto }: { entrega: EntregaDetalheApi; contexto: ContextoDoHistorico }) {
  const estado = estadoDoHistorico(entrega, contexto);
  const itens = entrega.ocorrencias.map<{ evento: OcorrenciaApi; provisoria: boolean; chave: string }>((evento) => ({
    evento, provisoria: false, chave: `s${evento.seq}`,
  }));
  const ultima = entrega.ultima_ocorrencia;
  if (entrega.historico_pendente && ultima && !entrega.ocorrencias.some((evento) => mesmaOcorrencia(evento, ultima))) {
    itens.push({ evento: ultima, provisoria: true, chave: "resumo" });
  }

  return (
    <section className="detalhe-historico cartao" aria-labelledby="titulo-historico-ocorrencias">
      <header className="detalhe-historico-cabecalho">
        <h2 id="titulo-historico-ocorrencias"><IconeDoDetalhe nome="historico" /> Histórico de ocorrências</h2>
        <div className="detalhe-historico-estado" role="status">
          <Tooltip classe={`detalhe-selo pilula-${estado.tom}`} rotulo={estado.rotulo} conteudo={estado.explicacao} alinhamento="fim">
            <IconeDoDetalhe nome={estado.tom === "ok" ? "check" : estado.tom === "alerta" || estado.tom === "erro" ? "alerta" : "relogio"} />
            {estado.rotulo}
          </Tooltip>
        </div>
      </header>
      {(estado.tom !== "ok" || itens.length === 0) && (
        <p className="detalhe-historico-nota">{estado.tom === "ok" ? "Nenhuma ocorrência registrada." : estado.explicacao}</p>
      )}
      {itens.length > 0 && (
        <ol className="linha-do-tempo">
          {itens.map(({ evento, provisoria, chave }, i) => (
            <EventoDoHistorico
              key={chave} evento={evento} provisoria={provisoria} agora={contexto.agora}
              maisRecente={!entrega.historico_pendente && i === itens.length - 1}
            />
          ))}
        </ol>
      )}
    </section>
  );
}

function EventoDoHistorico({ evento, provisoria, maisRecente, agora }: {
  evento: OcorrenciaApi;
  provisoria: boolean;
  maisRecente: boolean;
  agora: number;
}) {
  const tipo = EVENTOS.get(evento.tipo ?? "");
  const tipoLegivel = tipo?.rotulo ?? evento.tipo?.replaceAll("_", " ") ?? "Ocorrência";
  const titulo = evento.descricao || tipoLegivel;
  const tom = tipo?.icone === "alerta" ? "alerta" : tipo?.icone === "check" ? "ok" : "info";

  return (
    <li className="detalhe-evento" data-tom={tom} data-provisorio={provisoria}>
      <span className="detalhe-evento-icone"><IconeDoDetalhe nome={tipo?.icone ?? "historico"} /></span>
      <div className="detalhe-evento-corpo">
        <div className="detalhe-evento-topo">
          <h3>{titulo}</h3>
          {provisoria && <span className="marca marca-info">Resumo do portal</span>}
          {maisRecente && <span className="marca marca-neutra">Mais recente</span>}
        </div>
        <div className="detalhe-evento-metadata">
          {evento.ocorrido_em && <time dateTime={evento.ocorrido_em}><IconeDoDetalhe nome="relogio" />{formatarDataHora(evento.ocorrido_em)}</time>}
          {evento.local && <span><IconeDoDetalhe nome="destino" />{evento.local}</span>}
        </div>
      </div>
      <Tooltip
        classe="detalhe-evento-ajuda"
        rotulo={`Detalhes do evento: ${titulo}`}
        seletorHover=".detalhe-evento"
        alinhamento="fim"
        conteudo={(
          <span className="detalhe-tooltip-evento">
            <span>
              <strong>{tipoLegivel}</strong>{" "}
              {evento.ocorrido_em && <time dateTime={evento.ocorrido_em}>{haQuanto(evento.ocorrido_em, agora, "longo")}</time>}
            </span>
            <OrigemDoDado origem={provisoria ? "portal" : "base"} rotulo={provisoria ? "Resumo do portal" : "Gravado na base"} />
          </span>
        )}
      >
        <IconeDoDetalhe nome="info" />
      </Tooltip>
    </li>
  );
}
