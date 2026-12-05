/**
 * Saúde por rota (`saude_rotas`) e contadores (`estado_coletor.contadores`), lidos pela
 * página "Sincronização". Falha ao gravar aqui nunca derruba uma requisição: é só registro.
 *
 * Estados: ok | lenta (respondeu, acima do limiar) | limitada (429) | falhando (5xx, rede,
 * timeout, JSON inválido, envelope fora do contrato). Só as MUDANÇAS de estado vão para o log.
 */
import type { Conexao } from "@rotacerta/banco";
import { truncar } from "./erros.ts";
import type { Log } from "./log.ts";

export type RotaSaude = "login" | "renovar" | "conta" | "lista" | "detalhe" | "painel";
type EstadoRota = "ok" | "lenta" | "limitada" | "falhando";

export interface OpcoesTelemetria {
  /** Acima disto, uma resposta bem-sucedida deixa a rota "lenta". Padrão 5 s. */
  limiarLentaMs?: number;
  /** Intervalo de gravação dos contadores acumulados. Padrão 2 s. */
  descargaMs?: number;
}

export class Telemetria {
  readonly #sql: Conexao;
  readonly #log: Log;
  readonly #limiarLentaMs: number;
  readonly #descargaMs: number;
  readonly #estados = new Map<RotaSaude, EstadoRota>();
  #pendentes: Record<string, number> = {};
  #timer: NodeJS.Timeout | undefined;
  #avisouBanco = false;

  constructor(sql: Conexao, log: Log, opcoes: OpcoesTelemetria = {}) {
    this.#sql = sql;
    this.#log = log;
    this.#limiarLentaMs = opcoes.limiarLentaMs ?? 5_000;
    this.#descargaMs = opcoes.descargaMs ?? 2_000;
  }

  #mudou(rota: RotaSaude, novo: EstadoRota, detalhe: string): void {
    const antes = this.#estados.get(rota);
    this.#estados.set(rota, novo);
    if (antes === novo) return;
    // A primeira resposta boa não é notícia; a recuperação de uma falha é.
    if (novo === "ok" && antes === undefined) return;
    this.#log("saude", `${rota}: ${antes ?? "desconhecido"} → ${novo}${detalhe ? ` (${detalhe})` : ""}`);
  }

  /** `true` se gravou. Falha só registra (uma vez até o banco voltar). */
  async #gravar(consulta: () => Promise<unknown>): Promise<boolean> {
    try {
      await consulta();
      this.#avisouBanco = false;
      return true;
    } catch (e) {
      if (!this.#avisouBanco) this.#log("banco", `não consegui registrar saúde ou contadores: ${(e as Error).message}`);
      this.#avisouBanco = true;
      return false;
    }
  }

  async sucesso(rota: RotaSaude, latenciaMs: number): Promise<void> {
    const estado: EstadoRota = latenciaMs > this.#limiarLentaMs ? "lenta" : "ok";
    this.#mudou(rota, estado, estado === "lenta" ? `${latenciaMs} ms` : "");
    await this.#gravar(
      () => this.#sql`
        update saude_rotas set
          desde = case when estado = ${estado} then desde else now() end,
          estado = ${estado}, ultimo_sucesso_em = now(), falhas_consecutivas = 0,
          latencia_ms = ${Math.max(0, Math.round(latenciaMs))}
        where rota = ${rota}`,
    );
  }

  async limitada(rota: RotaSaude, texto: string): Promise<void> {
    const detalhe = truncar(texto);
    this.#mudou(rota, "limitada", detalhe);
    await this.#gravar(
      () => this.#sql`
        update saude_rotas set
          desde = case when estado = 'limitada' then desde else now() end,
          estado = 'limitada', ultima_falha_em = now(), ultimo_erro = ${detalhe}
        where rota = ${rota}`,
    );
  }

  async falha(rota: RotaSaude, texto: string): Promise<void> {
    const detalhe = truncar(texto);
    this.#mudou(rota, "falhando", detalhe);
    await this.#gravar(
      () => this.#sql`
        update saude_rotas set
          desde = case when estado = 'falhando' then desde else now() end,
          estado = 'falhando', ultima_falha_em = now(), ultimo_erro = ${detalhe},
          falhas_consecutivas = falhas_consecutivas + 1
        where rota = ${rota}`,
    );
  }

  /** Acumula em memória; grava em lote a cada `descargaMs` (menos escrita por requisição). */
  incrementar(chave: string, n = 1): void {
    this.#pendentes[chave] = (this.#pendentes[chave] ?? 0) + n;
    // unref: um contador pendente não segura o processo (o encerramento descarrega explicitamente).
    this.#timer ??= setTimeout(() => void this.descarregar(), this.#descargaMs).unref();
  }

  /**
   * Grava os contadores acumulados (chamado também no encerramento e nos testes). As descargas são
   * enfileiradas: quando esta promessa resolve, tudo o que foi contado antes já está no banco.
   */
  descarregar(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#fila = this.#fila.then(() => this.#descarregarAgora());
    return this.#fila;
  }

  #fila: Promise<void> = Promise.resolve();

  async #descarregarAgora(): Promise<void> {
    const delta = this.#pendentes;
    if (Object.keys(delta).length === 0) return;
    this.#pendentes = {};
    const gravou = await this.#gravar(
      () => this.#sql`
        update estado_coletor set contadores = contadores || (
          select coalesce(jsonb_object_agg(d.key, coalesce((estado_coletor.contadores ->> d.key)::bigint, 0) + d.value::bigint), '{}'::jsonb)
          from jsonb_each_text(${this.#sql.json(delta)}) d
        )
        where id = 1`,
    );
    if (!gravou) {
      // Devolve o delta: os contadores não se perdem em silêncio; vão na próxima descarga
      // (o laço descarrega a cada ciclo). Sem novo timer aqui: com o banco fora, seria um laço.
      for (const [k, n] of Object.entries(delta)) this.#pendentes[k] = (this.#pendentes[k] ?? 0) + n;
    }
  }
}
