/** Bloco "Reconciliação" da página Sincronização: última varredura, varredura em andamento e o botão de pedir uma. */
import { portaReconciliacaoHttp } from "../adaptadores/portaReconciliacao.ts";
import { useReconciliacao } from "../aplicacao/useReconciliacao.ts";
import { EXPLICACAO_DA_RECONCILIACAO, type AndamentoDaVarredura, type UltimaVarredura } from "../dominio/reconciliacao.ts";
import { formatarDataHoraSegundos, haQuanto } from "../formato.ts";
import { AjudaDaSincronizacao } from "./AjudaDaSincronizacao.tsx";
import "./reconciliacao.css";

export function ReconciliacaoDaSincronizacao({ agora }: { agora: number }) {
  const { visao, pedir, erro } = useReconciliacao(portaReconciliacaoHttp);
  if (!visao) return null;
  const { botao, mensagem, andamento, ultima } = visao;
  return (
    <section className="cartao sinc-reconciliacao" aria-labelledby="sinc-titulo-reconciliacao">
      <div className="sinc-reconciliacao-topo">
        <h2 id="sinc-titulo-reconciliacao">
          <AjudaDaSincronizacao rotulo="Reconciliação" explicacao={EXPLICACAO_DA_RECONCILIACAO} />
        </h2>
        <button type="button" className="sinc-reconciliar" disabled={botao.desabilitado} onClick={pedir}>
          {botao.rotulo}
        </button>
      </div>
      <div aria-live="polite">
        {mensagem && <p className="sinc-reconciliacao-mensagem" data-tom={mensagem.tom}>{mensagem.texto}</p>}
        {erro && <p className="sinc-reconciliacao-mensagem" data-tom="erro" role="alert">{erro}</p>}
      </div>
      <div className="sinc-reconciliacao-corpo">
        <AndamentoDaReconciliacao andamento={andamento} agora={agora} />
        <UltimaDaReconciliacao ultima={ultima} agora={agora} />
      </div>
    </section>
  );
}

function AndamentoDaReconciliacao({ andamento, agora }: { andamento: AndamentoDaVarredura | null; agora: number }) {
  return (
    <div className="sinc-reconciliacao-bloco">
      <h3>
        <AjudaDaSincronizacao
          rotulo="Varredura em andamento"
          explicacao="A varredura lê a lista, confere as entregas que sumiram e compara as contagens com o painel. O coletor a faz entre os ciclos do incremental."
        />
      </h3>
      {andamento === null ? <p className="discreto">Nenhuma.</p> : (
        <>
          <p className="sinc-reconciliacao-etapa">
            {andamento.numero && <span className="sinc-reconciliacao-numero">{andamento.numero}</span>}
            <span>{andamento.rotulo}</span>
          </p>
          <p className="discreto">{andamento.explicacao}</p>
          {andamento.progresso && (
            <>
              <div
                className="progresso" role="progressbar" aria-label="Progresso da leitura da lista"
                aria-valuenow={andamento.progresso.percentual} aria-valuemin={0} aria-valuemax={100}
              >
                <div className="progresso-barra" style={{ width: `${andamento.progresso.percentual}%` }} />
              </div>
              <p>{andamento.progresso.texto}</p>
            </>
          )}
          {andamento.iniciada_em && (
            <p className="discreto">
              Começou <time dateTime={andamento.iniciada_em} title={formatarDataHoraSegundos(andamento.iniciada_em)}>{haQuanto(andamento.iniciada_em, agora, "longo")}</time>.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function UltimaDaReconciliacao({ ultima, agora }: { ultima: UltimaVarredura; agora: number }) {
  return (
    <div className="sinc-reconciliacao-bloco">
      <h3>
        <AjudaDaSincronizacao
          rotulo="Última varredura"
          explicacao="A última varredura que leu a lista inteira e chegou ao fim. O resumo mostra o que ela encontrou."
        />
      </h3>
      {ultima.concluida_em && (
        <p>
          Concluída{" "}
          <time dateTime={ultima.concluida_em} title={formatarDataHoraSegundos(ultima.concluida_em)}>{haQuanto(ultima.concluida_em, agora, "longo")}</time>
          {ultima.duracao && <>, em {ultima.duracao}</>}
          {ultima.atendeu_pedido && <span className="discreto"> · a pedido</span>}
        </p>
      )}
      {ultima.vazio && <p className="discreto">{ultima.vazio}</p>}
      {ultima.resumo.length > 0 && (
        <ul className="sinc-reconciliacao-resumo">
          {ultima.resumo.map((linha) => (
            <li key={linha.texto} data-tom={linha.tom}>{linha.texto}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
