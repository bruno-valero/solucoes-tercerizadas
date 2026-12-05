/** Lista de entregas: filtro de status, busca, ordenação, paginação e atualização automática. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { EntregaItem } from "@rotacerta/contratos/api";
import { ErroDaApi, listarEntregas, type FiltrosLista } from "./api.ts";
import { Aviso, Carregando, SeloStatus } from "./componentes.tsx";
import { INTERVALO_MS, useAgora, useStatus } from "./consultas.ts";
import { formatarData, formatarDataHora, formatarInteiro, haQuanto, ordenarStatus, rotuloStatus } from "./formato.ts";
import { caixaPrecisaDeSincronizar, codigosQueMudaram, descreverErro, destaquesAtivos, registrarDestaques } from "./logica.ts";
import { filtrosDe, hrefDaLista, hrefDoDetalhe, navegar, useHref } from "./navegacao.ts";

const ORDENACOES: { valor: FiltrosLista["ordenar"]; rotulo: string }[] = [
  { valor: "-criado_em", rotulo: "Mais recentes (registro)" },
  { valor: "-atualizado_em", rotulo: "Atualizadas há pouco" },
  { valor: "atualizado_em", rotulo: "Atualizadas há mais tempo" },
];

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

export function Lista() {
  const href = useHref();
  const filtros = filtrosDe(href);
  const agora = useAgora();

  // A caixa de busca tem estado próprio para digitar sem a URL (e a consulta) mudarem a cada tecla.
  const [textoBusca, setTextoBusca] = useState(filtros.busca);
  const filtrosAtuais = useRef(filtros);
  filtrosAtuais.current = filtros;
  // URL -> caixa só quando a mudança veio de fora; senão o espaço final digitado seria engolido.
  useEffect(() => {
    if (caixaPrecisaDeSincronizar(filtros.busca, textoBusca)) setTextoBusca(filtros.busca);
  }, [filtros.busca]); // eslint-disable-line react-hooks/exhaustive-deps
  // Caixa -> URL com atraso, lendo os filtros DE AGORA (não os de quando a tecla foi apertada).
  useEffect(() => {
    const id = setTimeout(() => {
      const atuais = filtrosAtuais.current;
      const nova = textoBusca.trim();
      if (nova !== atuais.busca) navegar(hrefDaLista({ ...atuais, busca: nova, pagina: 1 }), true);
    }, 350);
    return () => clearTimeout(id);
  }, [textoBusca]);

  const chave = JSON.stringify(filtros);
  const consulta = useQuery({
    queryKey: ["entregas", filtros],
    queryFn: () => listarEntregas(filtros),
    refetchInterval: INTERVALO_MS,
    placeholderData: keepPreviousData, // sem piscar ao trocar de página, filtro ou durante a atualização
  });
  const status = useStatus(filtros.ausentes);
  const dados = consulta.data;
  const mudaram = useLinhasQueMudaram(dados?.itens, chave, consulta.isPlaceholderData);

  // Se a lista encolheu e a página pedida deixou de existir, volta para a última.
  useEffect(() => {
    if (dados && dados.total_paginas > 0 && filtros.pagina > dados.total_paginas) {
      navegar(hrefDaLista({ ...filtros, pagina: dados.total_paginas }), true);
    }
  }, [dados?.total_paginas]); // eslint-disable-line react-hooks/exhaustive-deps

  const mudar = (parcial: Partial<FiltrosLista>) => navegar(hrefDaLista({ ...filtros, pagina: 1, ...parcial }));

  return (
    <section>
      <div className="barra-ferramentas">
        <label className="campo">
          <span>Status</span>
          <select value={filtros.status} onChange={(e) => mudar({ status: e.target.value })}>
            <option value="">Todos ({formatarInteiro(status.data?.total)})</option>
            {ordenarStatus(status.data?.itens ?? []).map((s) => (
              <option key={s.status} value={s.status}>
                {rotuloStatus(s.status)} ({formatarInteiro(s.total)})
              </option>
            ))}
            {/* Mantém a opção escolhida visível mesmo que o status tenha sumido do banco. */}
            {filtros.status && !status.data?.itens.some((s) => s.status === filtros.status) && (
              <option value={filtros.status}>{rotuloStatus(filtros.status)} (0)</option>
            )}
          </select>
        </label>
        <label className="campo campo-busca">
          <span>Busca</span>
          <input
            type="search"
            placeholder="Código, nota fiscal, pedido ou destinatário"
            value={textoBusca}
            onChange={(e) => setTextoBusca(e.target.value)}
          />
        </label>
        <label className="campo">
          <span>Ordenar por</span>
          <select value={filtros.ordenar} onChange={(e) => mudar({ ordenar: e.target.value as FiltrosLista["ordenar"] })}>
            {ORDENACOES.map((o) => (
              <option key={o.valor} value={o.valor}>
                {o.rotulo}
              </option>
            ))}
          </select>
        </label>
        <label className="campo campo-marcar">
          <input type="checkbox" checked={filtros.ausentes} onChange={(e) => mudar({ ausentes: e.target.checked })} />
          <span>Mostrar ausentes no portal{status.data ? ` (${formatarInteiro(status.data.ausentes)})` : ""}</span>
        </label>
      </div>

      <div className="linha-info">
        <span>
          {dados ? `${formatarInteiro(dados.total)} entrega${dados.total === 1 ? "" : "s"}` : " "}
          {filtros.busca || filtros.status ? " com os filtros atuais" : ""}
        </span>
        <span className="discreto" title="Quando o coletor gravou a última alteração no banco">
          {dados ? `Última alteração gravada ${haQuanto(dados.atualizado_ate, agora)}` : ""}
          {consulta.isFetching && !consulta.isPending ? " · atualizando…" : ""}
        </span>
      </div>

      {consulta.isError && !dados && <Aviso tipo="erro">Não foi possível carregar a lista. {mensagemDeErro(consulta.error)}</Aviso>}
      {consulta.isError && dados && <Aviso tipo="alerta">{mensagemDeErro(consulta.error)} Mostrando os últimos dados recebidos; tentando de novo…</Aviso>}
      {consulta.isPending && <Carregando />}

      {dados && (
        <div className="tabela-envoltorio">
          <table className="tabela">
            <thead>
              <tr>
                <th>Código</th>
                <th>Nota fiscal</th>
                <th>Destinatário</th>
                <th>Origem</th>
                <th>Status</th>
                <th>Previsão</th>
                <th>Atualizado em</th>
              </tr>
            </thead>
            <tbody>
              {dados.itens.map((e) => (
                <LinhaEntrega key={e.codigo_rastreio} entrega={e} mudou={mudaram.has(e.codigo_rastreio)} />
              ))}
              {dados.itens.length === 0 && (
                <tr>
                  <td colSpan={7} className="vazio">
                    {dados.total === 0 && !filtros.busca && !filtros.status
                      ? "Nenhuma entrega no banco ainda. O coletor ainda não gravou nada; veja a página Sincronização."
                      : "Nenhuma entrega encontrada com esses filtros."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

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

function LinhaEntrega({ entrega: e, mudou }: { entrega: EntregaItem; mudou: boolean }) {
  const abrir = () => navegar(hrefDoDetalhe(e.codigo_rastreio));
  return (
    <tr
      className={`linha-clicavel${mudou ? " linha-mudou" : ""}${e.ausente_no_portal ? " linha-ausente" : ""}`}
      onClick={abrir}
      onKeyDown={(ev) => ev.key === "Enter" && abrir()}
      tabIndex={0}
    >
      <td className="codigo">
        <a
          href={hrefDoDetalhe(e.codigo_rastreio)}
          onClick={(ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            abrir();
          }}
        >
          {e.codigo_rastreio}
        </a>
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
      <td>{formatarData(e.previsao_entrega)}</td>
      <td>{formatarDataHora(e.atualizado_em)}</td>
    </tr>
  );
}
