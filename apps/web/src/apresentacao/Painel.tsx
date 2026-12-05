import type { PainelApi } from "@rotacerta/contratos/api";
import type { FiltrosLista } from "../adaptadores/api.ts";
import { usePainel } from "../aplicacao/usePainel.ts";
import { Aviso, Carregando, LinhaComDetalhe, LinkRastreio, SeloStatus } from "../componentes.tsx";
import { useAgora, useSincronizacao } from "../consultas.ts";
import { avisosDaSincronizacao, frescorDaLista } from "../dominio/avisosPortal.ts";
import { formatarData, formatarInteiro, haQuanto } from "../formato.ts";
import { abrirLista } from "../navegacao.ts";
import { EtapasDoPainel } from "./EtapasDoPainel.tsx";
import { GraficoDoPainel } from "./GraficoDoPainel.tsx";
import { MapaDoPainel } from "./MapaDoPainel.tsx";
import { SincronizacaoDaEntrega } from "./SincronizacaoDaEntrega.tsx";
import { Tooltip } from "./Tooltip.tsx";
import "./painel.css";

const percentual = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });

export function Painel() {
  const { data, isError, refetch } = usePainel();
  const agora = useAgora();
  const sincronizacao = useSincronizacao();
  const avisos = avisosDaSincronizacao(sincronizacao.data);
  const frescor = frescorDaLista(sincronizacao.data, agora, sincronizacao.isError || isError, avisos.lista.length > 0);
  return (
    <div className="painel">
      <div className="painel-cabecalho">
        <h1>Painel de entregas</h1>
      </div>
      {isError && (
        <Aviso tipo="erro">
          {data ? "Mostrando os últimos indicadores disponíveis." : "Não foi possível carregar o painel."}{" "}
          <button type="button" onClick={() => void refetch()}>Tentar novamente</button>
        </Aviso>
      )}
      {!data && !isError && <Carregando texto="Carregando painel…" />}
      {data && (
        <>
          <Indicadores dados={data.indicadores} />
          <div className="painel-visoes">
            <MapaDoPainel dados={data.por_uf} semUf={data.transito_sem_uf} agora={agora} frescor={frescor} avisos={avisos.lista} />
            <div className="painel-visoes-laterais">
              <EtapasDoPainel dados={data.por_status} dias={data.por_dia} agora={agora} />
              <GraficoDoPainel dados={data.por_dia} agora={agora} avisos={avisos.lista} />
            </div>
          </div>
          <Recentes dados={data.recentes} agora={agora} avisos={avisos.entrega} />
        </>
      )}
    </div>
  );
}

function Indicador({ nome, valor, resumo, detalhe, unidade, filtros }: {
  nome: string;
  valor: string;
  resumo: string;
  detalhe: string;
  unidade?: string;
  filtros?: Partial<FiltrosLista>;
}) {
  const abrir = filtros ? () => abrirLista(filtros) : undefined;
  return (
    <div
      className={abrir ? "painel-bloco painel-indicador painel-indicador-clicavel" : "painel-bloco painel-indicador"}
      onClick={abrir && ((evento) => {
        if (evento.target instanceof Element && evento.target.closest("button")) return;
        abrir();
      })}
    >
      <dt>
        <Tooltip
          rotulo={abrir ? `${nome}, ver entregas` : nome}
          onAcionar={abrir}
          classe="painel-indicador-gatilho"
          seletorHover=".painel-indicador"
          alinhamento="inicio"
          conteudo={(
            <span className="painel-tooltip-metrica">
              <strong className="painel-tooltip-titulo">{nome}</strong>
              <strong className="painel-tooltip-valor">{valor}{unidade && ` ${unidade}`}</strong>
              <span className="tooltip-secundario">{detalhe}</span>
            </span>
          )}
        >
          {nome}
        </Tooltip>
      </dt>
      <dd className="painel-indicador-numero">{valor}{unidade && <small> {unidade}</small>}</dd>
      <dd className="painel-auxiliar">{resumo}</dd>
    </div>
  );
}

function Indicadores({ dados }: { dados: PainelApi["indicadores"] }) {
  const { pontualidade, tempo_medio: tempo } = dados;
  return (
    <dl className="painel-indicadores" aria-label="Indicadores de entrega">
      <Indicador
        nome="Pontualidade"
        valor={pontualidade.avaliadas > 0 ? percentual.format(pontualidade.no_prazo / pontualidade.avaliadas) : "—"}
        resumo="Entregues no prazo, últimos 30 dias"
        detalhe={pontualidade.avaliadas > 0
          ? `${formatarInteiro(pontualidade.no_prazo)} de ${formatarInteiro(pontualidade.avaliadas)} entregas com previsão chegaram no prazo.`
          : "Nenhuma entrega concluída com previsão registrada no período."}
      />
      <Indicador
        nome="Em trânsito"
        filtros={{ recorte: "em_transito" }}
        valor={formatarInteiro(dados.em_transito)}
        resumo="Coletadas e ainda não entregues"
        detalhe="Inclui as etapas de coleta, transferência, rota de entrega e o status com ocorrência."
      />
      <Indicador
        nome="Atrasadas"
        filtros={{ recorte: "atrasadas" }}
        valor={formatarInteiro(dados.atrasadas)}
        resumo="Previsão de entrega vencida"
        detalhe="Entregas em aberto com previsão anterior ao dia de hoje."
      />
      <Indicador
        nome="Tempo médio de entrega"
        valor={tempo.horas === null ? "—" : decimal.format(tempo.horas)}
        unidade={tempo.horas === null ? undefined : "h"}
        resumo="Da coleta à entrega, últimos 30 dias"
        detalhe={tempo.avaliadas > 0
          ? `${formatarInteiro(tempo.avaliadas)} de ${formatarInteiro(tempo.elegiveis)} entregas concluídas tinham histórico em dia e coleta registrada.`
          : "Nenhum histórico em dia com coleta registrada para calcular a média."}
      />
    </dl>
  );
}

function Recentes({ dados, agora, avisos }: {
  dados: PainelApi["recentes"];
  agora: number;
  avisos: readonly string[];
}) {
  return (
    <section className="painel-bloco painel-recentes" aria-labelledby="painel-titulo-recentes">
      <h2 id="painel-titulo-recentes">Atualizadas recentemente</h2>
      {dados.length === 0 ? <p className="painel-auxiliar">Nenhuma atualização registrada.</p> : (
        <div className="painel-recentes-rolagem">
          <table className="tabela tabela-simples">
            <thead>
              <tr>
                <th scope="col">Rastreio</th>
                <th scope="col">Destinatário</th>
                <th scope="col">Destino</th>
                <th scope="col">Status</th>
                <th scope="col">Previsão</th>
                <th scope="col">Última atualização</th>
              </tr>
            </thead>
            <tbody>
              {dados.map((entrega) => {
                const destino = [entrega.destinatario_cidade, entrega.destinatario_uf].filter(Boolean).join(" · ");
                return (
                  <LinhaComDetalhe key={entrega.codigo_rastreio} codigo={entrega.codigo_rastreio}>
                    <td><LinkRastreio codigo={entrega.codigo_rastreio} /></td>
                    <td>{entrega.destinatario_nome ?? "—"}</td>
                    <td>{destino || "—"}</td>
                    <td><SeloStatus status={entrega.status} /></td>
                    <td>{formatarData(entrega.previsao_entrega)}</td>
                    <td><SincronizacaoDaEntrega entrega={entrega} agora={agora} avisos={avisos} /></td>
                  </LinhaComDetalhe>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
