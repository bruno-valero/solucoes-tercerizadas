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
  /** `null` até a primeira gravação: a primeira chamada sempre grava (o banco pode ter um modo velho). */
  modo: Modo | null = null;
  motivo: string | null = null;

  constructor(sql: Conexao, log: Log) {
    this.#sql = sql;
    this.#log = log;
  }

  async definirModo(modo: Modo, motivo: string | null = null): Promise<void> {
    if (modo === this.modo && motivo === this.motivo) return;
    const anterior = this.modo;
    await this.#sql`update estado_coletor set modo = ${modo}, motivo_modo = ${motivo}, atualizado_em = now() where id = 1`;
    // Só depois de gravar: se o UPDATE falhar, a próxima chamada tenta de novo.
    this.modo = modo;
    this.motivo = motivo;
    const antes = anterior !== null && anterior !== modo ? ` (antes: ${anterior})` : "";
    this.#log("coletor", `modo ${modo}${motivo ? `: ${motivo}` : ""}${antes}`);
  }

  /** Grava a última resposta de /conta/estado (só campos conhecidos, sem `envio_link`). */
  async gravarConta(bruto: Record<string, unknown>): Promise<void> {
    await this.#sql`update estado_coletor set conta_estado = ${this.#sql.json(bruto as never)}, atualizado_em = now() where id = 1`;
  }
}

/**
 * Abre um alerta (ou incrementa o aberto com a mesma chave). Alertas são problemas de fidelidade
 * ou de protocolo que a interface mostra; não são log.
 */
export async function registrarAlerta(
  sql: Conexao,
  chave: string,
  tipo: string,
  detalhes: Record<string, unknown> = {},
  codigoRastreio: string | null = null,
): Promise<void> {
  await sql`
    insert into alertas (chave, tipo, codigo_rastreio, detalhes)
    values (${chave}, ${tipo}, ${codigoRastreio}, ${sql.json(detalhes as never)})
    on conflict (chave) where resolvido_em is null
    do update set contagem = alertas.contagem + 1, ultimo_em = now(), detalhes = excluded.detalhes`;
}
