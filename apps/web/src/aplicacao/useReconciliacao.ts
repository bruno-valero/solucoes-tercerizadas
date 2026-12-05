/**
 * Aplicação: caso de uso "reconciliar agora e acompanhar a varredura". Junta o polling da
 * sincronização, a regra de exibição (`dominio/reconciliacao.ts`) e a porta que faz o pedido.
 *
 * O acompanhamento (pedido enviado, varredura começou, terminou) vem só do estado do servidor,
 * que o polling de 4 s já traz; aqui só se aproveita a resposta do pedido para a tela mudar
 * na hora, sem esperar o próximo ciclo.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { SincronizacaoApi } from "@rotacerta/contratos/api";
import { CHAVE_SINCRONIZACAO, useAgora, useSincronizacao } from "../consultas.ts";
import { visaoDaReconciliacao, type VisaoDaReconciliacao } from "../dominio/reconciliacao.ts";
import { descreverErro } from "../logica.ts";
import type { PortaDeReconciliacao } from "./portas.ts";

/** A API recusa um segundo pedido em menos que isto; a mensagem de "recusado" some depois. */
const JANELA_DO_PEDIDO_MS = 30_000;

export interface ReconciliacaoAcompanhada {
  /** Nulo até a primeira resposta da sincronização. */
  visao: VisaoDaReconciliacao | null;
  pedir: () => void;
  /** Texto do erro do último clique (API fora do ar, 503, 403...), ou nulo. */
  erro: string | null;
}

export function useReconciliacao(porta: PortaDeReconciliacao): ReconciliacaoAcompanhada {
  const sinc = useSincronizacao();
  const agora = useAgora();
  const cliente = useQueryClient();
  const pedido = useMutation({
    mutationFn: () => porta.pedir(),
    onSuccess: (resposta) => {
      cliente.setQueryData<SincronizacaoApi>(CHAVE_SINCRONIZACAO, (d) => (d ? { ...d, reconciliacao: resposta.reconciliacao } : d));
      void cliente.invalidateQueries({ queryKey: CHAVE_SINCRONIZACAO });
    },
  });

  const d = sinc.data;
  const recusado = pedido.data?.registrado === false && Date.now() - pedido.submittedAt < JANELA_DO_PEDIDO_MS;
  const visao = d
    ? visaoDaReconciliacao(d.reconciliacao, { agora, cargaConcluida: d.carga.concluida, enviando: pedido.isPending, recusado })
    : null;
  const status = (pedido.error as { status?: unknown } | null)?.status;
  const erro = pedido.error
    ? `Não foi possível enviar o pedido. ${descreverErro(typeof status === "number" ? status : undefined, pedido.error.message)}`
    : null;
  return { visao, pedir: () => pedido.mutate(), erro };
}
