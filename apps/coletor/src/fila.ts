/**
 * Fila de detalhes (`fila_detalhes`): os históricos a buscar.
 *   0 = pedido pela interface (a API grava direto, `motivo='interface'`)
 *   1 = mudança vista pelo incremental (ou regressão a confirmar)
 *   2 = entrega não final (carga inicial)
 *   3 = entrega final (carga inicial)
 *   4 = reconciliação (etapa 9): divergência de hash, releitura das não finais, candidata a ausente
 * Deduplicada por código: um pedido repetido eleva a prioridade (LEAST), incrementa a versão e
 * reabre um item `esgotada`. Ao concluir, apaga só se a versão não mudou (um pedido que chegou
 * durante a busca não se perde).
 */
import type { Sql } from "./estado.ts";
import { truncar } from "./erros.ts";

export interface PedidoDetalhe {
  codigo: string;
  prioridade: number;
  /** Desempate dentro da prioridade (menor primeiro). Ex.: −epoch(criado_em) = mais recentes primeiro. */
  ordem?: number;
  motivo: string;
  regressaoEm?: number;
}

export interface ItemFila {
  codigo_rastreio: string;
  prioridade: number;
  versao: number;
  tentativas: number;
  motivo: string;
  regressao_atualizado_em: Date | null;
}

export interface OpcoesFila {
  /** Tentativas antes de `esgotada`. Padrão 6. */
  maxTentativas?: number;
  /** Backoff por item: base e teto. Padrão 30 s e 10 min. */
  backoffBaseMs?: number;
  backoffTetoMs?: number;
}

/**
 * Enfileira (ou eleva) vários pedidos numa só instrução. Códigos repetidos: fica o mais urgente.
 * `reabrirEsgotada: false` (divergências e releituras da reconciliação): um item `esgotada` fica
 * como está; senão cada varredura reabriria todos os esgotados.
 */
export async function enfileirar(sql: Sql, pedidos: PedidoDetalhe[], { reabrirEsgotada = true } = {}): Promise<void> {
  const porCodigo = new Map<string, PedidoDetalhe>();
  for (const p of pedidos) {
    const atual = porCodigo.get(p.codigo);
    if (!atual || p.prioridade < atual.prioridade) porCodigo.set(p.codigo, p);
  }
  if (porCodigo.size === 0) return;
  const linhas = [...porCodigo.values()].map((p) => ({
    codigo_rastreio: p.codigo,
    prioridade: p.prioridade,
    ordem: p.ordem ?? 0,
    motivo: p.motivo,
    regressao_atualizado_em: p.regressaoEm === undefined ? null : new Date(p.regressaoEm),
  }));
  await sql`
    insert into fila_detalhes ${sql(linhas)}
    on conflict (codigo_rastreio) do update set
      prioridade = least(fila_detalhes.prioridade, excluded.prioridade),
      ordem = case when excluded.prioridade < fila_detalhes.prioridade then excluded.ordem
        when excluded.prioridade = fila_detalhes.prioridade then least(fila_detalhes.ordem, excluded.ordem)
        else fila_detalhes.ordem end,
      motivo = case when excluded.prioridade < fila_detalhes.prioridade then excluded.motivo else fila_detalhes.motivo end,
      regressao_atualizado_em = coalesce(excluded.regressao_atualizado_em, fila_detalhes.regressao_atualizado_em),
      versao = fila_detalhes.versao + 1,
      solicitado_em = now(),
      estado = 'pendente',
      tentativas = case when fila_detalhes.estado = 'esgotada' then 0 else fila_detalhes.tentativas end,
      proxima_tentativa_em = case when fila_detalhes.estado = 'esgotada' then now() else fila_detalhes.proxima_tentativa_em end
    where ${reabrirEsgotada} or fila_detalhes.estado <> 'esgotada'`;
}

export class Fila {
  readonly #sql: Sql;
  readonly #maxTentativas: number;
  readonly #backoffBaseMs: number;
  readonly #backoffTetoMs: number;

  constructor(sql: Sql, opcoes: OpcoesFila = {}) {
    this.#sql = sql;
    this.#maxTentativas = opcoes.maxTentativas ?? 6;
    this.#backoffBaseMs = opcoes.backoffBaseMs ?? 30_000;
    this.#backoffTetoMs = opcoes.backoffTetoMs ?? 600_000;
  }

  enfileirar(pedidos: PedidoDetalhe[], opcoes?: { reabrirEsgotada?: boolean }): Promise<void> {
    return enfileirar(this.#sql, pedidos, opcoes);
  }

  /** O próximo item vencido com prioridade entre `min` e `max`, por (prioridade, ordem). */
  async proximo(min: number, max: number): Promise<ItemFila | undefined> {
    const [l] = await this.#sql<ItemFila[]>`
      select codigo_rastreio, prioridade, versao, tentativas, motivo, regressao_atualizado_em from fila_detalhes
      where estado = 'pendente' and proxima_tentativa_em <= now() and prioridade between ${min} and ${max}
      order by prioridade, ordem, proxima_tentativa_em
      limit 1`;
    return l;
  }

  /** Milissegundos até o próximo item vencer (`null` se não há pendentes). */
  async proximoEmMs(): Promise<number | null> {
    const [l] = await this.#sql<{ ms: number | null }[]>`
      select extract(epoch from (min(proxima_tentativa_em) - now())) * 1000 as ms
      from fila_detalhes where estado = 'pendente'`;
    return l?.ms === null || l?.ms === undefined ? null : Math.max(0, Number(l.ms));
  }

  /** Concluído: apaga só se ninguém pediu de novo durante a busca. */
  async concluir(item: ItemFila): Promise<void> {
    await this.#sql`delete from fila_detalhes where codigo_rastreio = ${item.codigo_rastreio} and versao = ${item.versao}`;
  }

  /**
   * Falha do item: backoff próprio (ou `esperaMs`, se dado); esgota depois de `maxTentativas`.
   * Devolve `true` se esgotou.
   */
  async falhar(item: ItemFila, erro: string, esperaMs?: number): Promise<boolean> {
    const tentativas = item.tentativas + 1;
    const esgotou = tentativas >= this.#maxTentativas;
    const ms = esperaMs ?? Math.min(this.#backoffTetoMs, this.#backoffBaseMs * 2 ** (tentativas - 1));
    const resultado = await this.#sql`
      update fila_detalhes set tentativas = ${tentativas}, ultimo_erro = ${truncar(erro)},
        proxima_tentativa_em = now() + ${ms} * interval '1 millisecond',
        estado = ${esgotou ? "esgotada" : "pendente"}
      where codigo_rastreio = ${item.codigo_rastreio} and versao = ${item.versao}`;
    return esgotou && resultado.count > 0;
  }

  /**
   * Reabre até `limite` itens esgotados cuja última espera venceu há mais de `aposMs` (a espera de
   * um esgotado é o backoff da última falha, até 10 min: na prática, 15–25 min depois de esgotar),
   * com prioridade 4 e
   * UMA tentativa só (`tentativas = máximo − 1`): um item que continua falhando volta a esgotar na
   * primeira falha, então o custo por varredura fica limitado a `limite` leituras. Só banco.
   */
  async reabrirEsgotadas(aposMs: number, limite: number): Promise<string[]> {
    const linhas = await this.#sql<{ codigo_rastreio: string }[]>`
      update fila_detalhes set estado = 'pendente', prioridade = 4, motivo = 'reabertura',
        tentativas = ${Math.max(0, this.#maxTentativas - 1)}, versao = versao + 1,
        solicitado_em = now(), proxima_tentativa_em = now()
      where codigo_rastreio in (
        select codigo_rastreio from fila_detalhes
        where estado = 'esgotada' and proxima_tentativa_em < now() - ${aposMs} * interval '1 millisecond'
        order by proxima_tentativa_em limit ${limite})
        and estado = 'esgotada'
      returning codigo_rastreio`;
    return linhas.map((l) => l.codigo_rastreio);
  }

  /** Adia sem contar tentativa (falha do portal inteiro, não do item). */
  async adiar(item: ItemFila, ms: number): Promise<void> {
    await this.#sql`
      update fila_detalhes set proxima_tentativa_em = now() + ${ms} * interval '1 millisecond'
      where codigo_rastreio = ${item.codigo_rastreio} and versao = ${item.versao}`;
  }

  async contar(): Promise<{ pendentes: number; esgotadas: number }> {
    const [l] = await this.#sql<{ pendentes: number; esgotadas: number }[]>`
      select count(*) filter (where estado = 'pendente') as pendentes, count(*) filter (where estado = 'esgotada') as esgotadas
      from fila_detalhes`;
    return l ?? { pendentes: 0, esgotadas: 0 };
  }
}
