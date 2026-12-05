/**
 * Relógio do portal falso. Dois tempos:
 * - `agora()`: o tempo do protocolo (validade do token e do cookie, janela do limite de requisições,
 *   limite de login, duração das falhas);
 * - `agoraSim()`: o tempo dos dados (quando as entregas ganham ocorrências). É ele que o cabeçalho
 *   HTTP `Date` mostra, para ficar coerente com `criado_em`/`atualizado_em`.
 *
 * Os dados:
 * - modo `manual`: só andam com `avancar(ms)` (testes determinísticos);
 * - modo `automatico`: seguem o relógio real; `velocidade` os acelera (demo).
 *
 * O protocolo (relógio **híbrido**):
 * - `protocolo: "real"` (padrão): anda em tempo real nos dois modos, e `avancar` NÃO o move. Assim
 *   um cliente que espera o `X-RateLimit-Reset` de 2 s é liberado de verdade, mesmo com os dados
 *   parados (no modo manual, sem isso, ele receberia 429 para sempre);
 * - `protocolo: "manual"`: fica parado e só anda com `avancar`, junto com os dados. Serve para
 *   testes que precisam vencer token, cookie ou janela sem esperar.
 *
 * Os instantes do protocolo que a API mostra ao cliente (`expira_em` do token) são sempre postos
 * na linha do tempo dos dados (`agoraSim() + tempo restante`), a mesma do `Date`.
 */

/** Instante inicial padrão do modo manual: logo depois das últimas amostras reais. */
export const INICIO_MANUAL = Date.parse("2026-12-04T22:00:00-03:00");

export interface OpcoesRelogio {
  modo?: "manual" | "automatico";
  /** Instante inicial dos dados (ms, texto ISO ou Date). Padrão: `INICIO_MANUAL` ou o relógio real. */
  inicio?: number | string | Date;
  /** Multiplicador do tempo dos dados em relação ao real. Só vale no modo automático. Padrão 1. */
  velocidade?: number;
  /** Tempo do protocolo: `real` (padrão; anda sozinho, `avancar` não o move) ou `manual` (só `avancar`). */
  protocolo?: "real" | "manual";
}

export class Relogio {
  readonly modo: "manual" | "automatico";
  readonly velocidade: number;
  readonly protocolo: "real" | "manual";
  #inicioSim: number;
  #inicioReal: number;
  #deslocamentoDados = 0;
  #deslocamentoProtocolo = 0;

  constructor(opcoes: OpcoesRelogio = {}) {
    this.modo = opcoes.modo ?? "manual";
    this.velocidade = this.modo === "automatico" ? (opcoes.velocidade ?? 1) : 1;
    this.protocolo = opcoes.protocolo ?? "real";
    this.#inicioReal = Date.now();
    const pedido = opcoes.inicio === undefined ? undefined : new Date(opcoes.inicio).getTime();
    if (pedido !== undefined && Number.isNaN(pedido)) throw new Error(`Instante inicial inválido: ${String(opcoes.inicio)}`);
    this.#inicioSim = pedido ?? (this.modo === "manual" ? INICIO_MANUAL : this.#inicioReal);
  }

  /** Garante que o tempo dos dados comece depois de `minimoMs` (as amostras reais não podem estar no futuro). */
  garantirInicioApos(minimoMs: number): void {
    if (this.#inicioSim < minimoMs) this.#inicioSim = minimoMs;
  }

  /** Tempo do protocolo, em ms (só serve para comparar com outros instantes do protocolo). */
  agora(): number {
    return this.protocolo === "real" ? Date.now() : this.#inicioReal + this.#deslocamentoProtocolo;
  }

  /** Tempo dos dados, em ms: o que o cabeçalho `Date` mostra. */
  agoraSim(): number {
    if (this.modo === "manual") return this.#inicioSim + this.#deslocamentoDados;
    return this.#inicioSim + (Date.now() - this.#inicioReal) * this.velocidade + this.#deslocamentoDados;
  }

  /** Avança o tempo dos dados em `ms` e, com `protocolo: "manual"`, também o do protocolo. */
  avancar(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError("Só é possível avançar o relógio (ms >= 0).");
    this.#deslocamentoDados += ms;
    if (this.protocolo === "manual") this.#deslocamentoProtocolo += ms;
  }
}
