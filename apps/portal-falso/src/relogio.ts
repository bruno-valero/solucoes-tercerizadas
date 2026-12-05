/**
 * Relógio do portal falso. Dois tempos:
 * - `agora()`: o tempo do protocolo (validade do token, cookie, janelas de limite);
 * - `agoraSim()`: o tempo dos dados (quando as entregas ganham ocorrências).
 *
 * No modo `manual` os dois são o mesmo e só andam com `avancar(ms)`: testes determinísticos, sem
 * relógio real. No modo `automatico` seguem o relógio real; `velocidade` acelera só o tempo dos
 * dados (demo), para que o token continue durando minutos de verdade.
 */

/** Instante inicial padrão do modo manual: logo depois das últimas amostras reais. */
export const INICIO_MANUAL = Date.parse("2026-12-04T22:00:00-03:00");

export interface OpcoesRelogio {
  modo?: "manual" | "automatico";
  /** Instante inicial dos dados (ms, texto ISO ou Date). Padrão: `INICIO_MANUAL` ou o relógio real. */
  inicio?: number | string | Date;
  /** Multiplicador do tempo dos dados em relação ao real. Só vale no modo automático. Padrão 1. */
  velocidade?: number;
}

export class Relogio {
  readonly modo: "manual" | "automatico";
  readonly velocidade: number;
  #inicioSim: number;
  #inicioReal: number;
  #deslocamento = 0;

  constructor(opcoes: OpcoesRelogio = {}) {
    this.modo = opcoes.modo ?? "manual";
    this.velocidade = this.modo === "automatico" ? (opcoes.velocidade ?? 1) : 1;
    this.#inicioReal = Date.now();
    const pedido = opcoes.inicio === undefined ? undefined : new Date(opcoes.inicio).getTime();
    if (pedido !== undefined && Number.isNaN(pedido)) throw new Error(`Instante inicial inválido: ${String(opcoes.inicio)}`);
    this.#inicioSim = pedido ?? (this.modo === "manual" ? INICIO_MANUAL : this.#inicioReal);
  }

  /** Garante que o tempo dos dados comece depois de `minimoMs` (as amostras reais não podem estar no futuro). */
  garantirInicioApos(minimoMs: number): void {
    if (this.#inicioSim < minimoMs) this.#inicioSim = minimoMs;
  }

  /** Tempo do protocolo, em ms. */
  agora(): number {
    return this.modo === "manual" ? this.#inicioSim + this.#deslocamento : Date.now() + this.#deslocamento;
  }

  /** Tempo dos dados, em ms. */
  agoraSim(): number {
    if (this.modo === "manual") return this.#inicioSim + this.#deslocamento;
    return this.#inicioSim + (Date.now() - this.#inicioReal) * this.velocidade + this.#deslocamento;
  }

  /** Avança os dois tempos em `ms`. */
  avancar(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError("Só é possível avançar o relógio (ms >= 0).");
    this.#deslocamento += ms;
  }
}
