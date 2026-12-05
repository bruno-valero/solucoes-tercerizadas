/** Lista de entregas: filtro de status, busca, ordenação, paginação e atualização automática. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { EntregaItem } from "@rotacerta/contratos/api";
import { ErroDaApi, listarEntregas, type FiltrosLista } from "./adaptadores/api.ts";
import { Aviso, Carregando, LinhaComDetalhe, LinkRastreio, SeloStatus } from "./componentes.tsx";
import { INTERVALO_MS, useAgora, useSincronizacao, useStatus } from "./consultas.ts";
import { avisosDaSincronizacao } from "./dominio/avisosPortal.ts";
import { formatarData, formatarDataHora, formatarInteiro, haQuanto } from "./formato.ts";
import { codigosQueMudaram, descreverErro, destaquesAtivos, registrarDestaques } from "./logica.ts";
import { CAMINHO_OCORRENCIAS, useFiltrosDaLista, type CaminhoDaLista } from "./navegacao.ts";
import { FiltrosDasEntregas } from "./apresentacao/FiltrosDasEntregas.tsx";
import { SincronizacaoDaEntrega } from "./apresentacao/SincronizacaoDaEntrega.tsx";
import { Tooltip } from "./apresentacao/Tooltip.tsx";

/**
 * Linhas que mudaram entre uma atualização automática e a anterior (mesma consulta): as que
 * ganharam um `sincronizado_em` novo ou que entraram na página. Cada código tem o seu prazo
 * (ver `registrarDestaques`), então o destaque sempre acaba. Dados provisórios (a página
 * anterior mostrada enquanto a nova carrega) são ignorados.
 */
function useLinhasQueMudaram(itens: EntregaItem[] | undefined, chaveConsulta: string, provisorio: boolean): Set<string> {
  const anterior = useRef<{ chave: string; mapa: Map<string, string> } | null>(null);
  const [prazos, setPrazos] = useState<ReadonlyMap<string, number>>(new Map());

  useEffect(() => {
    if (!itens || provisorio) return;
    const mapa = new Map(itens.map((i) => [i.codigo_rastreio, i.sincronizado_em]));
    const antes = anterior.current;
    anterior.current = { chave: chaveConsulta, mapa };
    // Primeira carga, ou outra página/filtro: nada para comparar.
    const mudaram = antes && antes.chave === chaveConsulta ? codigosQueMudaram(antes.mapa, mapa) : [];
    if (mudaram.length > 0) setPrazos((atuais) => registrarDestaques(atuais, mudaram, Date.now()));
  }, [itens, chaveConsulta, provisorio]);

  // A tela re-renderiza todo segundo (`useAgora`), o que basta para o destaque expirar.
  return destaquesAtivos(prazos, Date.now());
}

export function Lista({ caminho }: { caminho: CaminhoDaLista }) {
  const ocorrencias = caminho === CAMINHO_OCORRENCIAS;
  const { filtros, definir } = useFiltrosDaLista(caminho);
  const agora = useAgora();
  const sincronizacao = useSincronizacao();
  const avisos = avisosDaSincronizacao(sincronizacao.data).entrega;

  const chave = JSON.stringify(filtros);
  const filtrada = Boolean(filtros.busca || filtros.uf || filtros.desde || (!ocorrencias && (filtros.status || filtros.recorte)));
  const consulta = useQuery({
    queryKey: ["entregas", filtros],
    queryFn: () => listarEntregas(filtros),
    refetchInterval: INTERVALO_MS,
    placeholderData: keepPreviousData, // sem piscar ao trocar de página, filtro ou durante a atualização
  });
  const status = useStatus(filtros.ausentes);
  const dados = consulta.data;
  const totalPaginas = dados?.total_paginas ?? 0;
  const mudaram = useLinhasQueMudaram(dados?.itens, chave, consulta.isPlaceholderData);

  // Se a lista encolheu e a página pedida deixou de existir, volta para a última.
  useEffect(() => {
    if (!consulta.isPlaceholderData && totalPaginas > 0 && filtros.pagina > totalPaginas) {
      definir({ ...filtros, pagina: totalPaginas }, true);
    }
  }, [consulta.isPlaceholderData, totalPaginas, filtros, definir]);

  const mudar = (parcial: Partial<FiltrosLista>) => definir({ ...filtros, pagina: 1, ...parcial });
  let mensagemVazia = "Nenhuma entrega encontrada com esses filtros.";
  if (ocorrencias) {
    mensagemVazia = filtrada ? "Nenhuma entrega com ocorrência encontrada com esses filtros." : "Nenhuma entrega com ocorrência.";
  } else if (dados?.total === 0 && !filtrada) {
    mensagemVazia = "Nenhuma entrega no banco ainda. O coletor ainda não gravou nada; veja a página Sincronização.";
  }

  return (
    <section>
      <header className="entregas-cabecalho">
        <h1>{ocorrencias ? "Entregas com ocorrência" : "Entregas"}</h1>
        <div className="entregas-ausentes">
          <div>
            <div className="entregas-ausentes-titulo">
              <strong id="entregas-ausentes-rotulo">Incluir ausentes no portal{status.data ? ` (${formatarInteiro(status.data.ausentes)})` : ""}</strong>
              <Tooltip
                classe="entregas-ausentes-icone-ajuda"
                rotulo="O que significa uma entrega ausente no portal?"
                seletorHover=".entregas-ausentes"
                alinhamento="fim"
                conteudo={(
                  <>
                    <span>Uma entrega ausente já foi sincronizada. Depois, ela deixou de aparecer na lista completa do portal, e o portal informou que não encontrou a entrega ao consultar seu código.</span>
                    <span className="tooltip-secundario">Ao ligar esta opção, você inclui essas entregas na lista para consultar os dados e o histórico já salvos.</span>
                  </>
                )}
              >
                <span aria-hidden="true">?</span>
              </Tooltip>
            </div>
            <span id="entregas-ausentes-ajuda">Entregas na base que o portal deixou de listar.</span>
          </div>
          <button
            type="button"
            className="entregas-ausentes-controle"
            role="switch"
            aria-labelledby="entregas-ausentes-rotulo"
            aria-describedby="entregas-ausentes-ajuda"
            aria-checked={filtros.ausentes}
            onClick={() => mudar({ ausentes: !filtros.ausentes })}
          />
        </div>
      </header>
      <FiltrosDasEntregas caminho={caminho} dados={status.data} />

      <div className="linha-info">
        <span>
          {dados ? `${formatarInteiro(dados.total)} entrega${dados.total === 1 ? "" : "s"}` : " "}
          {filtrada ? " com os filtros atuais" : ""}
        </span>
        <span className="discreto" title="Quando o coletor gravou a última alteração no banco">
          {dados ? `Última alteração gravada ${haQuanto(dados.atualizado_ate, agora)}` : ""}
          {consulta.isFetching && !consulta.isPending ? " · atualizando…" : ""}
        </span>
      </div>

      {consulta.isError && !dados && <Aviso tipo="erro">Não foi possível carregar a lista. {mensagemDeErro(consulta.error)}</Aviso>}
      {consulta.isError && dados && <Aviso tipo="alerta">{mensagemDeErro(consulta.error)} Mostrando os últimos dados recebidos; tentando de novo…</Aviso>}
      {consulta.isPending && <Carregando />}

      {dados && <TabelaDeEntregas caminho={caminho} itens={dados.itens} mudaram={mudaram} agora={agora} avisos={avisos} mensagemVazia={mensagemVazia} />}

      {dados && dados.total_paginas > 1 && (
        <nav className="paginacao" aria-label="Paginação">
          <button disabled={filtros.pagina <= 1} onClick={() => mudar({ pagina: 1 })}>
            « Primeira
          </button>
          <button disabled={filtros.pagina <= 1} onClick={() => mudar({ pagina: filtros.pagina - 1 })}>
            ‹ Anterior
          </button>
          <span>
            Página {formatarInteiro(dados.pagina)} de {formatarInteiro(dados.total_paginas)}
          </span>
          <button disabled={filtros.pagina >= dados.total_paginas} onClick={() => mudar({ pagina: filtros.pagina + 1 })}>
            Próxima ›
          </button>
          <button disabled={filtros.pagina >= dados.total_paginas} onClick={() => mudar({ pagina: dados.total_paginas })}>
            Última »
          </button>
        </nav>
      )}
    </section>
  );
}

function mensagemDeErro(erro: Error): string {
  return descreverErro(erro instanceof ErroDaApi ? erro.status : undefined, erro.message);
}

function TabelaDeEntregas({ caminho, itens, mudaram, agora, avisos, mensagemVazia }: {
  caminho: CaminhoDaLista;
  itens: EntregaItem[];
  mudaram: ReadonlySet<string>;
  agora: number;
  avisos: readonly string[];
  mensagemVazia: string;
}) {
  const colunas = ["Código", "Nota fiscal", "Destinatário", "Origem", "Status"];
  if (caminho === CAMINHO_OCORRENCIAS) colunas.push("Última ocorrência");
  colunas.push("Previsão", "Última atualização");

  return (
    <div className="tabela-envoltorio">
      <table className="tabela">
        <thead>
          <tr>{colunas.map((coluna) => <th key={coluna} scope="col">{coluna}</th>)}</tr>
        </thead>
        <tbody>
          {itens.map((entrega) => (
            <LinhaEntrega
              key={entrega.codigo_rastreio} caminho={caminho} entrega={entrega}
              mudou={mudaram.has(entrega.codigo_rastreio)} agora={agora} avisos={avisos}
            />
          ))}
          {itens.length === 0 && <tr><td colSpan={colunas.length} className="vazio">{mensagemVazia}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function LinhaEntrega({ caminho, entrega: e, mudou, agora, avisos }: {
  caminho: CaminhoDaLista;
  entrega: EntregaItem;
  mudou: boolean;
  agora: number;
  avisos: readonly string[];
}) {
  const classe = [mudou && "linha-mudou", e.ausente_no_portal && "linha-ausente"].filter(Boolean).join(" ");
  const ultima = e.ultima_ocorrencia;
  return (
    <LinhaComDetalhe codigo={e.codigo_rastreio} caminho={caminho} classe={classe}>
      <td>
        <LinkRastreio codigo={e.codigo_rastreio} caminho={caminho} />
        {e.formato_inesperado && (
          <span className="marca marca-alerta" title="O portal enviou um campo em formato inesperado">
            formato
          </span>
        )}
        {e.ausente_no_portal && (
          <span className="marca marca-neutra" title="Não aparece mais no portal">
            ausente
          </span>
        )}
      </td>
      <td>{e.nota_fiscal ?? "—"}</td>
      <td>
        <div>{e.destinatario.nome ?? "—"}</div>
        <div className="discreto">{[e.destinatario.cidade, e.destinatario.uf].filter(Boolean).join("/") || "—"}</div>
      </td>
      <td>{[e.origem.cidade, e.origem.uf].filter(Boolean).join("/") || "—"}</td>
      <td>
        <SeloStatus status={e.status} />
        {e.historico_pendente && (
          <span className="marca marca-info" title="O histórico completo ainda está sendo buscado">
            atualizando
          </span>
        )}
      </td>
      {caminho === CAMINHO_OCORRENCIAS && (
        <td className="celula-ultima-ocorrencia">
          {ultima ? (
            <>
              <div>{ultima.descricao || ultima.tipo || "Ocorrência"}</div>
              <div className="discreto">{[ultima.ocorrido_em && formatarDataHora(ultima.ocorrido_em), ultima.local].filter(Boolean).join(" · ")}</div>
            </>
          ) : <span className="discreto">—</span>}
        </td>
      )}
      <td>{formatarData(e.previsao_entrega)}</td>
      <td><SincronizacaoDaEntrega entrega={e} agora={agora} avisos={avisos} /></td>
    </LinhaComDetalhe>
  );
}
