/**
 * Modelo interno da simulação: a entrega com o seu plano de ocorrências, e a máquina de
 * estados de `docs/modelo/estados.md`. O status é sempre função do tipo da última ocorrência.
 */
import type { StatusConhecido } from "@rotacerta/contratos";
import { formatarDataHora, interpretarDataHora } from "./datas.ts";

/** Tipo da última ocorrência → status (docs/modelo/estados.md). */
export const STATUS_POR_TIPO: Record<string, StatusConhecido> = {
  entrega_registrada: "aguardando_coleta",
  coleta_realizada: "coletada",
  saida_filial: "em_transferencia",
  saiu_para_entrega: "em_rota_entrega",
  nova_tentativa: "em_rota_entrega",
  atraso_transferencia: "ocorrencia",
  avaria: "ocorrencia",
  entrega_realizada: "entregue",
  devolucao: "devolvida",
  cancelamento: "cancelada",
};

/** Descrições observadas nas respostas reais. */
export const DESCRICAO_POR_TIPO: Record<string, string> = {
  entrega_registrada: "Entrega registrada no sistema da transportadora",
  coleta_realizada: "Coleta realizada no remetente",
  saida_filial: "Objeto em transferência para a unidade de destino",
  saiu_para_entrega: "Objeto saiu para entrega ao destinatário",
  nova_tentativa: "Nova tentativa de entrega agendada",
  atraso_transferencia: "Atraso na transferência entre unidades",
  avaria: "Avaria identificada na carga durante a transferência",
  entrega_realizada: "Entrega realizada com sucesso",
  devolucao: "Objeto devolvido ao remetente",
  cancelamento: "Entrega cancelada a pedido do embarcador",
};

/** Tipos cujo local é a unidade de origem (`Unidade Campinas/SP`); os demais usam a cidade de destino. */
const TIPOS_NA_ORIGEM = new Set([
  "entrega_registrada",
  "coleta_realizada",
  "saida_filial",
  "devolucao",
  "cancelamento",
]);

export interface Ocorrencia {
  tipo: string;
  descricao: string;
  local: string;
  ocorrido_em: string;
}

export interface Pessoa {
  nome: string;
  cidade: string;
  uf: string;
}

/**
 * Entrega na simulação: os campos do portal mais o estado interno (`plano`, `proximaEm`).
 * `criadoMs` e `atualizadoMs` são caches numéricos de `criado_em` e `atualizado_em`.
 */
export interface Registro {
  /** Ordem de criação (desempate estável das ordenações). */
  seq: number;
  /** Ordem da última atualização (desempate estável das ordenações). */
  seqAtualizacao: number;
  codigo_rastreio: string;
  nota_fiscal: string;
  pedido_cliente: string;
  destinatario: Pessoa;
  origem: { cidade: string; uf: string };
  peso_kg: number;
  volumes: number;
  valor_mercadoria: number;
  valor_frete: number;
  status: string;
  previsao_entrega: string;
  entregue_em: string | null;
  criado_em: string;
  atualizado_em: string;
  ocorrencias: Ocorrencia[];
  criadoMs: number;
  atualizadoMs: number;
  /** Tipos das ocorrências que ainda vão acontecer, em ordem. */
  plano: string[];
  /** Quando acontece o próximo passo do plano (ms); `null` se a entrega terminou. */
  proximaEm: number | null;
  /**
   * Só nos grupos de empate (`empates: "instavel"`): os intervalos entre as ocorrências, iguais
   * para todos do grupo. É o que mantém `atualizado_em` empatado enquanto a entrega anda.
   */
  intervalos?: number[];
}

export function localDaOcorrencia(tipo: string, r: Pick<Registro, "origem" | "destinatario">): string {
  return TIPOS_NA_ORIGEM.has(tipo)
    ? `Unidade ${r.origem.cidade}/${r.origem.uf}`
    : `${r.destinatario.cidade}/${r.destinatario.uf}`;
}

export interface OpcoesOcorrencia {
  /** Status explícito (para tipos fora da máquina de estados). */
  status?: string;
  descricao?: string;
  local?: string;
  /** Valor de `atualizado_em`; padrão: o próprio `ocorrido_em`. */
  atualizadoMs?: number;
}

/**
 * Acrescenta uma ocorrência e atualiza status, `entregue_em` e `atualizado_em`.
 * Por padrão mantém I3 a I7 de docs/modelo/invariantes.md; as falhas de dados passam opções para quebrá-las.
 */
export function aplicarOcorrencia(
  r: Registro,
  tipo: string,
  ms: number,
  seqAtualizacao: number,
  opcoes: OpcoesOcorrencia = {},
): void {
  const ocorrencia: Ocorrencia = {
    tipo,
    descricao: opcoes.descricao ?? DESCRICAO_POR_TIPO[tipo] ?? `Ocorrência ${tipo}`,
    local: opcoes.local ?? localDaOcorrencia(tipo, r),
    ocorrido_em: formatarDataHora(ms),
  };
  r.ocorrencias.push(ocorrencia);
  r.status = opcoes.status ?? STATUS_POR_TIPO[tipo] ?? r.status;
  if (r.status === "entregue") r.entregue_em = tipo === "entrega_realizada" || !r.entregue_em ? ocorrencia.ocorrido_em : r.entregue_em;
  else r.entregue_em = null;
  const atualizado = opcoes.atualizadoMs ?? ms;
  r.atualizado_em = formatarDataHora(atualizado);
  r.atualizadoMs = Math.floor(atualizado / 1000) * 1000;
  r.seqAtualizacao = seqAtualizacao;
}

/** Recalcula os caches numéricos depois de uma mudança direta de `criado_em`/`atualizado_em`. */
export function ressincronizarCaches(r: Registro): void {
  r.criadoMs = interpretarDataHora(r.criado_em) ?? r.criadoMs;
  r.atualizadoMs = interpretarDataHora(r.atualizado_em) ?? r.atualizadoMs;
}

/** Campos extras injetados por `campo_novo`. */
export type CampoExtra = { nome: string; valor: (r: Registro) => unknown } | null;

/** Entrega como na LISTA: sem histórico, com `ultima_ocorrencia`. A ordem dos campos é a do portal. */
export function serializarResumo(r: Registro, extra: CampoExtra = null): Record<string, unknown> {
  const ultima = r.ocorrencias[r.ocorrencias.length - 1];
  const obj: Record<string, unknown> = {
    codigo_rastreio: r.codigo_rastreio,
    nota_fiscal: r.nota_fiscal,
    pedido_cliente: r.pedido_cliente,
    destinatario: { ...r.destinatario },
    origem: { ...r.origem },
    peso_kg: r.peso_kg,
    volumes: r.volumes,
    valor_mercadoria: r.valor_mercadoria,
    valor_frete: r.valor_frete,
    status: r.status,
    previsao_entrega: r.previsao_entrega,
    entregue_em: r.entregue_em,
    criado_em: r.criado_em,
    atualizado_em: r.atualizado_em,
    ultima_ocorrencia: ultima ? { ...ultima } : null,
  };
  if (extra) obj[extra.nome] = extra.valor(r);
  return obj;
}

/** Entrega como no DETALHE: o resumo mais `ocorrencias` em ordem cronológica. */
export function serializarDetalhe(r: Registro, extra: CampoExtra = null): Record<string, unknown> {
  return { ...serializarResumo(r, extra), ocorrencias: r.ocorrencias.map((o) => ({ ...o })) };
}
