/**
 * Regras puras da interface (sem React), separadas para serem testadas com `node --test`:
 * destaque de linhas que mudaram, sincronização da caixa de busca, repetição do pedido de
 * atualização e texto de erro/espera.
 */
import type { EntregaDetalheApi, OcorrenciaApi } from "@rotacerta/contratos/api";
import { formatarHoraSegundos } from "./formato.ts";

// ---------------------------------------------------------------------------
// Destaque de linhas que mudaram
// ---------------------------------------------------------------------------

/** Quanto tempo uma linha que mudou fica destacada. */
export const DESTAQUE_MS = 4_000;

/** Códigos cujo `sincronizado_em` mudou (ou que entraram na página) entre duas consultas da MESMA lista. */
export function codigosQueMudaram(anterior: ReadonlyMap<string, string> | null, atual: ReadonlyMap<string, string>): string[] {
  if (!anterior) return [];
  const mudaram: string[] = [];
  for (const [codigo, sincronizado] of atual) if (anterior.get(codigo) !== sincronizado) mudaram.push(codigo);
  return mudaram;
}

/**
 * Cada código tem o seu próprio prazo (instante em ms em que o destaque acaba). Não há timer que
 * cancele ou refaça remoções: o destaque vale enquanto `agora < prazo`, e prazos vencidos são
 * descartados aqui, a cada registro. Assim uma segunda atualização nunca deixa um destaque preso.
 */
export function registrarDestaques(
  prazos: ReadonlyMap<string, number>,
  codigos: readonly string[],
  agora: number,
  duracaoMs = DESTAQUE_MS,
): Map<string, number> {
  const novo = new Map<string, number>();
  for (const [codigo, prazo] of prazos) if (prazo > agora) novo.set(codigo, prazo);
  for (const codigo of codigos) novo.set(codigo, agora + duracaoMs);
  return novo;
}

export const destaquesAtivos = (prazos: ReadonlyMap<string, number>, agora: number): Set<string> =>
  new Set([...prazos].filter(([, prazo]) => prazo > agora).map(([codigo]) => codigo));

// ---------------------------------------------------------------------------
// Pedido de atualização ao abrir uma entrega com histórico pendente
// ---------------------------------------------------------------------------

export const MAX_PEDIDOS = 3;

export interface EstadoPedido {
  feitos: number;
  ultimoFalhou: boolean;
  emAndamento: boolean;
}

/**
 * Um pedido ao abrir; se ele falhar, repete no próximo ciclo de polling, no máximo
 * `MAX_PEDIDOS` por abertura. Pedido que deu certo não se repete (o coletor atende pela fila).
 */
export function deveSolicitar(pendente: boolean, e: EstadoPedido): boolean {
  if (!pendente || e.emAndamento) return false;
  if (e.feitos === 0) return true;
  return e.ultimoFalhou && e.feitos < MAX_PEDIDOS;
}

/** Pedido de detalhe de uma entrega na fila (como `GET /api/entregas/:codigo` informa). */
export interface FilaDaEntrega {
  estado: "pendente" | "esgotada";
  tentativas: number;
  proxima_tentativa_em: string;
}

/** Um histórico pendente pode ainda estar sem pedido na fila. */
export function situacaoHistorico(pendente: boolean, fila: FilaDaEntrega["estado"] | null | undefined): string {
  if (!pendente) return "Em dia";
  if (fila === "pendente") return "Na fila";
  if (fila === "esgotada") return "Tentativas esgotadas";
  return "Pendente, sem pedido na fila";
}

/**
 * Se o portal falhou para esta entrega, o atraso não é do coletor: ele respeita o backoff.
 * Devolve o motivo da espera ("nova tentativa às HH:MM:SS") ou `null` quando não há falha a explicar.
 */
export function explicarEspera(fila: FilaDaEntrega | null, agora: number, formatarHora: (iso: string) => string): string | null {
  if (!fila || fila.tentativas === 0) return null;
  if (fila.estado === "esgotada") {
    return `O portal falhou ${fila.tentativas} vezes para esta entrega e o coletor desistiu por ora.`;
  }
  if (Date.parse(fila.proxima_tentativa_em) <= agora) return null;
  return `Nova tentativa às ${formatarHora(fila.proxima_tentativa_em)} (o portal falhou para esta entrega).`;
}

export function mesmaOcorrencia(a: OcorrenciaApi | undefined, b: OcorrenciaApi | null): boolean {
  return !!a && !!b && a.tipo === b.tipo && a.ocorrido_em === b.ocorrido_em && a.descricao === b.descricao && a.local === b.local;
}

export interface ContextoDoHistorico {
  agora: number;
  demorou: boolean;
  pedidoFalhou: boolean;
  modo: string | null | undefined;
}

/** Distingue a disponibilidade do histórico do andamento do pedido que o atualiza. */
export function estadoDoHistorico(entrega: Pick<EntregaDetalheApi, "historico_pendente" | "ausente_no_portal" |
  "historico_ate" | "atualizado_em" | "ultima_ocorrencia" | "ocorrencias" | "fila">, contexto: ContextoDoHistorico) {
  if (entrega.ausente_no_portal) return {
    rotulo: "Histórico preservado", tom: "neutro",
    explicacao: "Esta entrega está ausente no portal. A linha do tempo mostra os eventos já guardados na base.",
  };
  if (!entrega.historico_pendente) return {
    rotulo: "Histórico em dia", tom: "ok",
    explicacao: "O histórico guardado acompanha a última atualização que o portal informou para esta entrega.",
  };
  const espera = explicarEspera(entrega.fila, contexto.agora, formatarHoraSegundos);
  if (entrega.fila?.estado === "esgotada") return {
    rotulo: "Tentativas esgotadas", tom: "erro",
    explicacao: espera ?? "O pedido de atualização chegou ao limite de tentativas. O histórico disponível segue abaixo.",
  };
  if (entrega.historico_ate && entrega.historico_ate === entrega.atualizado_em && entrega.ultima_ocorrencia &&
      !mesmaOcorrencia(entrega.ocorrencias.at(-1), entrega.ultima_ocorrencia)) return {
    rotulo: "Histórico divergente", tom: "alerta",
    explicacao: "O último evento do histórico recebido difere do resumo informado pelo portal. Os eventos disponíveis estão abaixo.",
  };
  if (contexto.pedidoFalhou) return {
    rotulo: "Falha ao pedir atualização", tom: "erro",
    explicacao: "A API local não confirmou o pedido de atualização. Os eventos já guardados continuam disponíveis.",
  };
  if (espera) return { rotulo: "Aguardando nova tentativa", tom: "alerta", explicacao: espera };
  if (contexto.modo === "espera" || contexto.modo === "parado") return {
    rotulo: contexto.modo === "espera" ? "Coletor em espera" : "Coletor parado",
    tom: "alerta", explicacao: "O estado do coletor está disponível na página Sincronização.",
  };
  if (contexto.demorou) return {
    rotulo: entrega.fila ? "Aguardando coletor" : "Atualização pendente", tom: "alerta",
    explicacao: entrega.fila ? "O pedido ainda está na fila de históricos." : "A base aguarda uma atualização e a fila ainda não confirmou um pedido ativo.",
  };
  return { rotulo: "Buscando histórico…", tom: "info", explicacao: "A atualização foi solicitada. Os eventos aparecem aqui assim que o coletor os grava." };
}

// ---------------------------------------------------------------------------
// Erros da API
// ---------------------------------------------------------------------------

/** Distingue API fora do ar, banco indisponível (503) e erro do servidor. */
export function descreverErro(status: number | undefined, mensagem: string): string {
  if (status === 0) return "A API está fora do ar ou inacessível.";
  if (status === 503) return "O banco de dados está indisponível.";
  if (status !== undefined && status >= 500) return `Erro no servidor (${status}).`;
  return mensagem;
}
