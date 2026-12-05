/** Detalhe de uma entrega: dados, avisos e a linha do tempo com o histórico completo. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { EntregaDetalheApi, OcorrenciaApi } from "@rotacerta/contratos/api";
import { buscarEntrega, ErroDaApi, pedirAtualizacao } from "./api.ts";
import { deveSolicitar, descreverErro, explicarEspera, type EstadoPedido } from "./logica.ts";
import { Aviso, Carregando, SeloStatus } from "./componentes.tsx";
import { INTERVALO_MS, useAgora, useSincronizacao } from "./consultas.ts";
import { formatarData, formatarDataHora, formatarDataHoraSegundos, formatarHoraSegundos, formatarInteiro, formatarPeso, formatarReais, haQuanto } from "./formato.ts";
import { voltar } from "./navegacao.ts";

/** Depois deste tempo sem o histórico chegar, a tela explica que o coletor ainda não atendeu. */
const DEMORA_MS = 30_000;

export function Detalhe({ codigo }: { codigo: string }) {
  const agora = useAgora();
  const sinc = useSincronizacao();
  const consulta = useQuery({
    queryKey: ["entrega", codigo],
    queryFn: () => buscarEntrega(codigo),
    refetchInterval: INTERVALO_MS,
    retry: (tentativas, erro) => !(erro instanceof ErroDaApi && erro.status === 404) && tentativas < 3,
  });
  const entrega = consulta.data;

  // Pede o detalhe com prioridade máxima ao abrir uma entrega com histórico pendente: um pedido
  // por abertura. Se falhar, repete no próximo ciclo do polling, no máximo MAX_PEDIDOS vezes.
  // O estado vive num ref do componente (que é recriado a cada abertura, pois tem `key={codigo}`).
  const pedido = useMutation({ mutationFn: () => pedirAtualizacao(codigo) });
  const estadoPedido = useRef<EstadoPedido>({ feitos: 0, ultimoFalhou: false, emAndamento: false });
  const desde = useRef<number | null>(null);
  const pendente = entrega?.historico_pendente === true;
  useEffect(() => {
    if (!deveSolicitar(pendente, estadoPedido.current)) return;
    const e = estadoPedido.current;
    e.feitos += 1;
    e.emAndamento = true;
    desde.current ??= Date.now();
    pedido.mutate(undefined, {
      onSuccess: () => {
        e.emAndamento = false;
        e.ultimoFalhou = false;
      },
      onError: () => {
        e.emAndamento = false;
        e.ultimoFalhou = true;
      },
    });
  }, [pendente, consulta.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pendente) desde.current = null;
  }, [pendente]);

  const botaoVoltar = (
    <button className="voltar" onClick={() => voltar("/")}>
      ‹ Voltar à lista
    </button>
  );

  if (consulta.isPending) return <section>{botaoVoltar}<Carregando /></section>;
  if (consulta.isError && !entrega) {
    const naoExiste = consulta.error instanceof ErroDaApi && consulta.error.status === 404;
    return (
      <section>
        {botaoVoltar}
        <Aviso tipo="erro">{naoExiste ? `Entrega ${codigo} não encontrada.` : `Não foi possível carregar a entrega. ${descreverErro(consulta.error instanceof ErroDaApi ? consulta.error.status : undefined, consulta.error.message)}`}</Aviso>
      </section>
    );
  }
  if (!entrega) return null;

  // Se o portal falhou para esta entrega, o coletor está respeitando o backoff: não é culpa dele.
  const espera = explicarEspera(entrega.fila, agora, formatarHoraSegundos);
  const demorou = pendente && !espera && desde.current !== null && Date.now() - desde.current > DEMORA_MS;
  const modo = sinc.data?.coletor.modo;

  return (
    <section>
      {botaoVoltar}
      <header className="cabecalho-detalhe">
        <div>
          <h2 className="codigo">{entrega.codigo_rastreio}</h2>
          <SeloStatus status={entrega.status} />
        </div>
        <div className="discreto">
          Sincronizado {haQuanto(entrega.sincronizado_em, agora)}
          {consulta.isFetching ? " · atualizando…" : ""}
        </div>
      </header>

      {consulta.isError && <Aviso tipo="alerta">{descreverErro(consulta.error instanceof ErroDaApi ? consulta.error.status : undefined, consulta.error.message)} Mostrando os últimos dados recebidos; tentando de novo…</Aviso>}
      {entrega.ausente_no_portal && (
        <Aviso tipo="alerta">
          Esta entrega não aparece mais no portal (ausente desde {formatarDataHora(entrega.ausente_desde)}). Os dados abaixo são os últimos que o portal informou.
        </Aviso>
      )}
      {entrega.formato_inesperado && (
        <Aviso tipo="alerta">
          O portal enviou algum campo em formato inesperado: <strong>{entrega.campos_invalidos.join(", ") || "campo não identificado"}</strong>.
          O valor original está guardado; aqui aparece como “—” ou com o último valor válido.
        </Aviso>
      )}
      {pendente && (
        <Aviso tipo="info">
          <strong>Buscando histórico…</strong> O histórico completo desta entrega está sendo atualizado a partir do portal.
          {pedido.isError && estadoPedido.current.feitos >= 3 && " Não foi possível pedir a atualização agora."}
          {espera && ` ${espera}`}
          {demorou && ` Ainda aguardando o coletor${modo ? ` (modo: ${modo})` : ""}; veja a página Sincronização.`}
        </Aviso>
      )}
      {entrega.alertas.map((a) => (
        <Aviso key={a.id} tipo="alerta">
          Alerta: {a.tipo}
          {a.contagem > 1 ? ` (${a.contagem} vezes)` : ""} — {formatarDataHora(a.ultimo_em)}
        </Aviso>
      ))}

      <div className="grade-detalhe">
        <Cartao titulo="Entrega">
          <Dado rotulo="Nota fiscal" valor={entrega.nota_fiscal} />
          <Dado rotulo="Pedido do cliente" valor={entrega.pedido_cliente} />
          <Dado rotulo="Previsão de entrega" valor={formatarData(entrega.previsao_entrega)} />
          <Dado rotulo="Entregue em" valor={entrega.entregue_em ? formatarDataHora(entrega.entregue_em) : "—"} />
          <Dado rotulo="Registrada no portal" valor={formatarDataHora(entrega.criado_em)} />
          <Dado rotulo="Atualizada no portal" valor={formatarDataHora(entrega.atualizado_em)} />
        </Cartao>
        <Cartao titulo="Destinatário">
          <Dado rotulo="Nome" valor={entrega.destinatario.nome} />
          <Dado rotulo="Cidade/UF" valor={[entrega.destinatario.cidade, entrega.destinatario.uf].filter(Boolean).join("/") || null} />
        </Cartao>
        <Cartao titulo="Origem">
          <Dado rotulo="Unidade despachante" valor={[entrega.origem.cidade, entrega.origem.uf].filter(Boolean).join("/") || null} />
        </Cartao>
        <Cartao titulo="Carga">
          <Dado rotulo="Peso" valor={formatarPeso(entrega.peso_kg)} />
          <Dado rotulo="Volumes" valor={formatarInteiro(entrega.volumes)} />
          <Dado rotulo="Valor da mercadoria" valor={formatarReais(entrega.valor_mercadoria)} />
          <Dado rotulo="Valor do frete" valor={formatarReais(entrega.valor_frete)} />
        </Cartao>
      </div>

      <h3>Histórico de ocorrências</h3>
      <LinhaDoTempo entrega={entrega} />
    </section>
  );
}

function Cartao({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="cartao">
      <h3>{titulo}</h3>
      <dl>{children}</dl>
    </div>
  );
}

function Dado({ rotulo, valor }: { rotulo: string; valor: string | null | undefined }) {
  return (
    <div className="dado">
      <dt>{rotulo}</dt>
      <dd>{valor === null || valor === undefined || valor === "" ? "—" : valor}</dd>
    </div>
  );
}

const mesmaOcorrencia = (a: OcorrenciaApi | undefined, b: OcorrenciaApi | null) =>
  !!a && !!b && a.tipo === b.tipo && a.ocorrido_em === b.ocorrido_em;

/**
 * O histórico guardado, do mais antigo ao mais recente. Se o histórico está atrás da última
 * ocorrência que a lista já mostra (histórico pendente), ela entra no fim, destacada
 * como "atualizando", até o histórico completo chegar.
 */
function LinhaDoTempo({ entrega }: { entrega: EntregaDetalheApi }) {
  const itens: { o: OcorrenciaApi; provisoria: boolean; chave: string }[] = entrega.ocorrencias.map((o) => ({ o, provisoria: false, chave: `s${o.seq}` }));
  const ultima = entrega.ultima_ocorrencia;
  if (entrega.historico_pendente && ultima && !mesmaOcorrencia(entrega.ocorrencias.at(-1), ultima)) {
    itens.push({ o: ultima, provisoria: true, chave: "ultima" });
  }
  if (itens.length === 0) {
    return <p className="discreto">{entrega.historico_pendente ? "Buscando histórico…" : "Nenhuma ocorrência registrada."}</p>;
  }
  return (
    <ol className="linha-do-tempo">
      {itens.map(({ o, provisoria, chave }, i) => (
        <li key={chave} className={provisoria ? "provisoria" : undefined}>
          <span className="ponto" aria-hidden="true" />
          <div className="ocorrencia">
            <div className="ocorrencia-topo">
              <strong>{o.descricao ?? o.tipo ?? "Ocorrência"}</strong>
              {provisoria && <span className="marca marca-info">atualizando</span>}
              {!provisoria && i === itens.length - 1 && !entrega.historico_pendente && <span className="marca marca-neutra">mais recente</span>}
            </div>
            <div className="discreto">
              {formatarDataHoraSegundos(o.ocorrido_em)}
              {o.local ? ` · ${o.local}` : ""}
              {o.tipo ? ` · ${o.tipo}` : ""}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}
