import type { AlertaApi, SincronizacaoApi } from "@rotacerta/contratos/api";
import { LinkRastreio } from "../componentes.tsx";
import { descreverAlerta } from "../dominio/alertas.ts";
import { formatarDataHoraSegundos, formatarInteiro, haQuanto } from "../formato.ts";
import { AjudaDaSincronizacao } from "./AjudaDaSincronizacao.tsx";

export function AlertasDaSincronizacao({ alertas, agora }: { alertas: SincronizacaoApi["alertas"]; agora: number }) {
  return (
    <section className="cartao sinc-alertas" aria-labelledby="sinc-titulo-alertas">
      <header className="sinc-cabecalho-cartao">
        <h2 id="sinc-titulo-alertas">
          <AjudaDaSincronizacao rotulo="Alertas abertos" explicacao="Situações detectadas pelo coletor que ainda não foram marcadas como resolvidas." />
        </h2>
        {alertas.abertos > 0 && <span className="sinc-contagem-alertas">{formatarInteiro(alertas.abertos)}</span>}
      </header>
      {alertas.itens.length === 0 ? (
        <p className="sinc-estado-vazio">Nenhum alerta aberto.</p>
      ) : (
        <ul className="sinc-lista-alertas">
          {alertas.itens.map((alerta) => <AlertaDaSincronizacao key={alerta.id} alerta={alerta} agora={agora} />)}
        </ul>
      )}
      {alertas.abertos > alertas.itens.length && (
        <p className="discreto">Exibindo os {formatarInteiro(alertas.itens.length)} alertas mais recentes de {formatarInteiro(alertas.abertos)} abertos.</p>
      )}
    </section>
  );
}

function AlertaDaSincronizacao({ alerta, agora }: { alerta: AlertaApi; agora: number }) {
  const { titulo, impacto, tom } = descreverAlerta(alerta.tipo);

  return (
    <li className="sinc-alerta-item" data-tom={tom}>
      <div className="sinc-alerta-titulo">
        <h3>{titulo}</h3>
        {alerta.contagem > 1 && <span className="sinc-alerta-deteccoes">{formatarInteiro(alerta.contagem)} detecções</span>}
      </div>
      <p>{impacto}</p>
      <div className="sinc-alerta-metadata">
        {alerta.codigo_rastreio && <LinkRastreio codigo={alerta.codigo_rastreio} />}
        <span>Aberto <time dateTime={alerta.primeiro_em}>{haQuanto(alerta.primeiro_em, agora, "longo")}</time></span>
        {alerta.contagem > 1 && <span>Última detecção <time dateTime={alerta.ultimo_em}>{haQuanto(alerta.ultimo_em, agora, "longo")}</time></span>}
      </div>
      <details className="sinc-expansivel">
        <summary>Ver detalhes<span className="sinc-visualmente-oculto"> de {titulo}</span></summary>
        <dl className="sinc-evidencia-resumo">
          <div><dt>Tipo</dt><dd><code>{alerta.tipo}</code></dd></div>
          <div><dt>Primeira detecção</dt><dd>{formatarDataHoraSegundos(alerta.primeiro_em)}</dd></div>
          <div><dt>Última detecção</dt><dd>{formatarDataHoraSegundos(alerta.ultimo_em)}</dd></div>
        </dl>
        {Object.keys(alerta.detalhes).length > 0 && <pre className="sinc-json"><code>{JSON.stringify(alerta.detalhes, null, 2)}</code></pre>}
      </details>
    </li>
  );
}
