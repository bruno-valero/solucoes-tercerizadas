/** Detalhe de uma entrega: dados, avisos e a linha do tempo com o histórico completo. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { AlertaApi } from "@rotacerta/contratos/api";
import { buscarEntrega, ErroDaApi, pedirAtualizacao } from "./adaptadores/api.ts";
import { deveSolicitar, descreverErro, type EstadoPedido } from "./logica.ts";
import { Aviso, Carregando, SeloStatus } from "./componentes.tsx";
import { INTERVALO_MS, useAgora, useSincronizacao } from "./consultas.ts";
import { descreverAlerta } from "./dominio/alertas.ts";
import { formatarData, formatarDataHora, formatarInteiro, formatarPeso, formatarReais, haQuanto } from "./formato.ts";
import { HistoricoDaEntrega } from "./apresentacao/HistoricoDaEntrega.tsx";
import { IconeDoDetalhe, type NomeIconeDoDetalhe } from "./apresentacao/IconeDoDetalhe.tsx";
import { OrigemDoDado } from "./apresentacao/OrigemDoDado.tsx";
import { voltar, type CaminhoDaLista } from "./navegacao.ts";
import "./apresentacao/detalhe.css";

/** Depois deste tempo sem o histórico chegar, a tela explica que o coletor ainda não atendeu. */
const DEMORA_MS = 30_000;

export function Detalhe({ codigo, caminho }: { codigo: string; caminho: CaminhoDaLista }) {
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
  // Aviso de que a releitura automática ao abrir falhou (abaixo); some quando um pedido dá certo.
  const [releituraFalhou, setReleituraFalhou] = useState<string | null>(null);
  const pedido = useMutation({ mutationFn: () => pedirAtualizacao(codigo), onSuccess: () => setReleituraFalhou(null) });
  const estadoPedido = useRef<EstadoPedido>({ feitos: 0, ultimoFalhou: false, emAndamento: false });
  const desde = useRef<number | null>(null);
  const pendente = entrega?.historico_pendente === true && !entrega.ausente_no_portal;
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

  // Ao abrir uma entrega sem pendência, pede uma releitura silenciosa do histórico (uma por
  // abertura; a API agrupa pedidos repetidos em 10 s e respeita o backoff do portal). É o que
  // pega uma ocorrência inserida no meio do histórico de uma entrega final: ela não muda a
  // lista nem o hash, e a reconciliação só relê as não finais. Com pendência, o efeito acima já pede.
  // Se o pedido falhar, a tela diz isso (discreto): o histórico mostrado é o guardado, sem conferência.
  const releuAoAbrir = useRef(false);
  useEffect(() => {
    if (releuAoAbrir.current || !entrega || entrega.ausente_no_portal || pendente) return;
    releuAoAbrir.current = true;
    pedirAtualizacao(codigo).catch((erro: unknown) =>
      setReleituraFalhou(descreverErro(erro instanceof ErroDaApi ? erro.status : undefined, (erro as Error)?.message ?? "").replace(/\.$/, "")),
    );
  }, [entrega, pendente]); // eslint-disable-line react-hooks/exhaustive-deps

  const botaoVoltar = (
    <button className="voltar" onClick={() => voltar(caminho)}>
      ‹ Voltar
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

  const contextoHistorico = {
    agora,
    demorou: desde.current !== null && Date.now() - desde.current >= DEMORA_MS,
    pedidoFalhou: pedido.isError && !deveSolicitar(pendente, estadoPedido.current),
    modo: sinc.data?.coletor.modo,
  };
  const camposInvalidos = entrega.campos_invalidos.map((campo) => campo.replaceAll("_", " ")).join(", ");

  return (
    <section className="detalhe-entrega">
      {botaoVoltar}
      <header className="cabecalho-detalhe">
        <div className="detalhe-identificacao">
          <h1 className="codigo">{entrega.codigo_rastreio}</h1>
          <SeloStatus status={entrega.status} />
        </div>
        <div className="discreto">
          <OrigemDoDado origem="base" rotulo="Gravada na base" /> {haQuanto(entrega.sincronizado_em, agora, "longo")}
          {consulta.isFetching ? " · atualizando…" : ""}
        </div>
      </header>

      {consulta.isError && <Aviso tipo="alerta">{descreverErro(consulta.error instanceof ErroDaApi ? consulta.error.status : undefined, consulta.error.message)} Mostrando os últimos dados recebidos; tentando de novo…</Aviso>}
      {entrega.ausente_no_portal && (
        <p className="detalhe-nota"><IconeDoDetalhe nome="alerta" /> <span>Entrega ausente no portal desde {formatarDataHora(entrega.ausente_desde)}. A tela mostra os dados já guardados.</span></p>
      )}
      {entrega.formato_inesperado && !entrega.alertas.some((alerta) => alerta.tipo === "formato_inesperado") && (
        <p className="detalhe-nota"><IconeDoDetalhe nome="alerta" /> <span>Formato inesperado em dados da entrega{camposInvalidos ? ` (${camposInvalidos})` : ""}.</span></p>
      )}
      {releituraFalhou && (
        <p className="detalhe-nota"><IconeDoDetalhe nome="alerta" /> <span>Não consegui pedir a conferência do histórico ao abrir ({releituraFalhou}). O histórico abaixo é o guardado na base.</span></p>
      )}
      {entrega.alertas.length > 0 && <AlertasDaEntrega alertas={entrega.alertas} camposInvalidos={camposInvalidos} />}

      <div className="grade-detalhe">
        <Cartao titulo="Entrega" icone="caixa">
          <Dado rotulo="Nota fiscal" valor={entrega.nota_fiscal} />
          <Dado rotulo="Pedido do cliente" valor={entrega.pedido_cliente} />
          <Dado rotulo="Previsão de entrega" valor={formatarData(entrega.previsao_entrega)} />
          <Dado rotulo="Entregue em" valor={entrega.entregue_em ? formatarDataHora(entrega.entregue_em) : "—"} />
          <Dado rotulo={<OrigemDoDado origem="portal" rotulo="Registrada no portal" />} valor={formatarDataHora(entrega.criado_em)} />
          <Dado rotulo={<OrigemDoDado origem="portal" rotulo="Atualizada no portal" />} valor={formatarDataHora(entrega.atualizado_em)} />
        </Cartao>
        <Cartao titulo="Destinatário" icone="destino">
          <Dado rotulo="Nome" valor={entrega.destinatario.nome} />
          <Dado rotulo="Cidade/UF" valor={[entrega.destinatario.cidade, entrega.destinatario.uf].filter(Boolean).join("/") || null} />
        </Cartao>
        <Cartao titulo="Origem" icone="origem">
          <Dado rotulo="Unidade despachante" valor={[entrega.origem.cidade, entrega.origem.uf].filter(Boolean).join("/") || null} />
        </Cartao>
        <Cartao titulo="Carga" icone="carga">
          <Dado rotulo="Peso" valor={formatarPeso(entrega.peso_kg)} />
          <Dado rotulo="Volumes" valor={formatarInteiro(entrega.volumes)} />
          <Dado rotulo="Valor da mercadoria" valor={formatarReais(entrega.valor_mercadoria)} />
          <Dado rotulo="Valor do frete" valor={formatarReais(entrega.valor_frete)} />
        </Cartao>
      </div>

      <HistoricoDaEntrega entrega={entrega} contexto={contextoHistorico} />
    </section>
  );
}

function Cartao({ titulo, icone, children }: { titulo: string; icone: NomeIconeDoDetalhe; children: React.ReactNode }) {
  return (
    <div className="cartao" data-cartao={icone}>
      <h2><IconeDoDetalhe nome={icone} /> {titulo}</h2>
      <dl>{children}</dl>
    </div>
  );
}

function Dado({ rotulo, valor }: { rotulo: React.ReactNode; valor: string | null | undefined }) {
  return (
    <div className="dado">
      <dt>{rotulo}</dt>
      <dd>{valor === null || valor === undefined || valor === "" ? "—" : valor}</dd>
    </div>
  );
}

function AlertasDaEntrega({ alertas, camposInvalidos }: { alertas: AlertaApi[]; camposInvalidos: string }) {
  return (
    <details className="detalhe-alertas">
      <summary><IconeDoDetalhe nome="alerta" /> {formatarInteiro(alertas.length)} {alertas.length === 1 ? "alerta desta entrega" : "alertas desta entrega"}</summary>
      <ul>
        {alertas.map((alerta) => {
          const { titulo, impacto } = descreverAlerta(alerta.tipo);
          return (
            <li key={alerta.id}>
              <strong>{titulo}</strong>
              <p>{impacto}{alerta.tipo === "formato_inesperado" && camposInvalidos ? ` Campos: ${camposInvalidos}.` : ""}</p>
              <span className="discreto">{alerta.contagem > 1 && `${formatarInteiro(alerta.contagem)} detecções · `}Última em {formatarDataHora(alerta.ultimo_em)}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
