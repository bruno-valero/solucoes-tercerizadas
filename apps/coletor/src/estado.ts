/**
 * Modo do coletor (`estado_coletor.modo` e `motivo_modo`), lido pela interface.
 *   iniciando → operando (ou carga, na 6b)
 *   espera:  a conta ou o login impedem o trabalho agora; o coletor consulta de tempos em tempos e retoma sozinho
 *   parado:  só uma correção humana resolve (credenciais, identidade do portal); nenhuma requisição
 * Só as mudanças vão para o log.
 */
import type { Conexao } from "@rotacerta/banco";
import type { Log } from "./log.ts";

export type Modo = "iniciando" | "carga" | "operando" | "espera" | "parado";

export class EstadoColetor {
  readonly #sql: Conexao;
  readonly #log: Log;
  modo: Modo = "iniciando";
  motivo: string | null = null;

  constructor(sql: Conexao, log: Log) {
    this.#sql = sql;
    this.#log = log;
  }

  async definirModo(modo: Modo, motivo: string | null = null): Promise<void> {
    if (modo === this.modo && motivo === this.motivo) return;
    const anterior = this.modo;
    this.modo = modo;
    this.motivo = motivo;
    this.#log("coletor", `modo ${modo}${motivo ? `: ${motivo}` : ""}${anterior !== modo ? ` (antes: ${anterior})` : ""}`);
    await this.#sql`update estado_coletor set modo = ${modo}, motivo_modo = ${motivo}, atualizado_em = now() where id = 1`;
  }

  /** Grava a última resposta de /conta/estado (já sem `envio_link`). */
  async gravarConta(bruto: Record<string, unknown>): Promise<void> {
    await this.#sql`update estado_coletor set conta_estado = ${this.#sql.json(bruto as never)}, atualizado_em = now() where id = 1`;
  }
}
