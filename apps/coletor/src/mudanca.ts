/**
 * Detecção de MUDANÇA TÉCNICA no portal (docs/plano/sincronizacao.md, "Mudança técnica no portal").
 *
 * Separa "fora do ar" (passa sozinho) de "mudou" (precisa de estudo):
 * - indisponibilidade (rede, timeout, 5xx, 503 HTML, 429) é só saúde da rota: nunca chega aqui;
 * - mudança técnica provável = a aplicação RESPONDE, mas diz que o nosso jeito de pedir não vale mais:
 *     `cliente_nao_suportado`  400 com esse código (o X-RC-Client mudou);
 *     `rota_inexistente`       404 `{"detail": "Not Found"}` (assinatura validada de rota inexistente,
 *                              sem cabeçalhos de limite) numa rota de dados que JÁ respondeu antes.
 *                              Diferente do `{"erro": "nao_encontrado"}` do detalhe, que é normal;
 *     `envelope`               200 sem `itens`/`total` na lista;
 *     `contrato`               a maioria dos itens de uma página violando o contrato no mesmo campo.
 * - persistência: 3 sinais seguidos na rota, cobrindo ≥ 1 min, com OUTRA rota saudável (respondeu
 *   normalmente nos últimos 3 min). Exceção: `cliente_nao_suportado` dispensa a outra rota saudável,
 *   porque ele recusa TODAS as rotas e é uma resposta explícita da aplicação, não indisponibilidade;
 * - então: alerta `mudanca_no_portal:<rota>` (rota, status, código, evidência curta, desde) e log claro;
 *   resolvido (`resolvido_em`) quando a rota volta a responder normalmente;
 * - `Deprecation`/`Sunset` em qualquer resposta: alerta `portal_descontinuacao` (aviso antecipado).
 */
import type { Conexao } from "@rotacerta/banco";
import { truncar } from "./erros.ts";
import { registrarAlerta } from "./estado.ts";
import type { Log } from "./log.ts";
import type { RotaSaude } from "./telemetria.ts";
import { hora } from "./tempo.ts";

export type CodigoMudanca = "cliente_nao_suportado" | "rota_inexistente" | "envelope" | "contrato";

export interface SinalMudanca {
  codigo: CodigoMudanca;
  status: number;
  /** Evidência curta (truncada antes de gravar). */
  evidencia: string;
}

export interface OpcoesVigia {
  /** Sinais seguidos para alertar. Padrão 3. */
  ocorrencias?: number;
  /** Tempo mínimo coberto pelos sinais seguidos. Padrão 60 s. */
  minimoMs?: number;
  /** Janela em que outra rota precisa ter respondido normalmente. Padrão 3 min. */
  saudeOutrasMs?: number;
  /** Relógio (testes). */
  agora?: () => number;
}

interface EstadoRota {
  seguidos: number;
  primeiroEm: number | null;
  ultimoNormalEm: number | null;
  alertaAberto: boolean;
}

export const ROTAS_DE_DADOS: readonly RotaSaude[] = ["lista", "detalhe", "painel"];

/** O corpo é exatamente a assinatura de rota inexistente do portal? */
export function ehRotaInexistente(corpo: unknown): boolean {
  if (typeof corpo !== "object" || corpo === null || Array.isArray(corpo)) return false;
  const o = corpo as Record<string, unknown>;
  return o.detail === "Not Found" && !("erro" in o);
}

export class VigiaPortal {
  readonly #sql: Conexao;
  readonly #log: Log;
  readonly #ocorrencias: number;
  readonly #minimoMs: number;
  readonly #saudeOutrasMs: number;
  readonly #agora: () => number;
  readonly #rotas = new Map<RotaSaude, EstadoRota>();
  readonly #jaRespondeu = new Set<RotaSaude>();
  readonly #descontinuacaoAvisada = new Set<string>();

  constructor(sql: Conexao, log: Log, opcoes: OpcoesVigia = {}) {
    this.#sql = sql;
    this.#log = log;
    this.#ocorrencias = opcoes.ocorrencias ?? 3;
    this.#minimoMs = opcoes.minimoMs ?? 60_000;
    this.#saudeOutrasMs = opcoes.saudeOutrasMs ?? 180_000;
    this.#agora = opcoes.agora ?? Date.now;
  }

  #estado(rota: RotaSaude): EstadoRota {
    let e = this.#rotas.get(rota);
    if (!e) {
      e = { seguidos: 0, primeiroEm: null, ultimoNormalEm: null, alertaAberto: false };
      this.#rotas.set(rota, e);
    }
    return e;
  }

  /** Rotas que já responderam (de execuções anteriores) e alertas ainda abertos. */
  async carregar(): Promise<void> {
    const rotas = await this.#sql<{ rota: RotaSaude }[]>`select rota from saude_rotas where ultimo_sucesso_em is not null`;
    for (const r of rotas) this.#jaRespondeu.add(r.rota);
    const abertos = await this.#sql<{ chave: string }[]>`
      select chave from alertas where resolvido_em is null and chave like 'mudanca_no_portal:%'`;
    for (const a of abertos) this.#estado(a.chave.slice("mudanca_no_portal:".length) as RotaSaude).alertaAberto = true;
  }

  jaRespondeu(rota: RotaSaude): boolean {
    return this.#jaRespondeu.has(rota);
  }

  /** A rota respondeu normalmente: zera os sinais e resolve o alerta, se houver. */
  async normal(rota: RotaSaude): Promise<void> {
    const e = this.#estado(rota);
    e.ultimoNormalEm = this.#agora();
    e.seguidos = 0;
    e.primeiroEm = null;
    this.#jaRespondeu.add(rota);
    if (e.alertaAberto) {
      await this.#sql`update alertas set resolvido_em = now() where chave = ${`mudanca_no_portal:${rota}`} and resolvido_em is null`;
      e.alertaAberto = false;
      this.#log("portal", `a rota ${rota} voltou a responder normalmente: alerta de mudança técnica resolvido`);
    }
  }

  /** Um sinal estrutural na rota. Alerta quando persiste. */
  async sinal(rota: RotaSaude, s: SinalMudanca): Promise<void> {
    const e = this.#estado(rota);
    const agora = this.#agora();
    e.seguidos++;
    e.primeiroEm ??= agora;
    if (e.alertaAberto || e.seguidos < this.#ocorrencias || agora - e.primeiroEm < this.#minimoMs) return;
    if (s.codigo !== "cliente_nao_suportado" && !this.#outrasSaudaveis(rota, agora)) return;
    const evidencia = truncar(s.evidencia, 200);
    await registrarAlerta(this.#sql, `mudanca_no_portal:${rota}`, "mudanca_no_portal", {
      rota,
      status: s.status,
      codigo: s.codigo,
      evidencia,
      desde: new Date(e.primeiroEm).toISOString(),
    });
    e.alertaAberto = true;
    this.#log(
      "portal",
      `o portal parece ter mudado na rota ${rota}: ${s.codigo} (${s.status}: ${evidencia}) em ${e.seguidos} tentativas seguidas desde ` +
        `${hora(e.primeiroEm)}. Confira no navegador; o prefixo das rotas de dados e o X-RC-Client são configuráveis no .env ` +
        `(PORTAL_PREFIXO_DADOS, PORTAL_CLIENTE)`,
    );
  }

  #outrasSaudaveis(rota: RotaSaude, agora: number): boolean {
    for (const [outra, e] of this.#rotas) {
      if (outra !== rota && e.ultimoNormalEm !== null && agora - e.ultimoNormalEm <= this.#saudeOutrasMs) return true;
    }
    return false;
  }

  /** `Deprecation`/`Sunset` em qualquer resposta: aviso antecipado (uma vez por valor). */
  async cabecalhos(rota: RotaSaude, h: Headers): Promise<void> {
    const deprecation = h.get("deprecation");
    const sunset = h.get("sunset");
    if (!deprecation && !sunset) return;
    const chave = `${deprecation ?? ""}|${sunset ?? ""}`;
    if (this.#descontinuacaoAvisada.has(chave)) return;
    await registrarAlerta(this.#sql, "portal_descontinuacao", "portal_descontinuacao", {
      rota,
      deprecation: deprecation ? truncar(deprecation, 100) : null,
      sunset: sunset ? truncar(sunset, 100) : null,
    });
    this.#descontinuacaoAvisada.add(chave);
    this.#log(
      "portal",
      `aviso: o portal anunciou descontinuação na rota ${rota} (Deprecation: ${truncar(deprecation ?? "-", 60)}; Sunset: ${truncar(sunset ?? "-", 60)})`,
    );
  }
}
