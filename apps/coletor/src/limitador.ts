/**
 * Limitador global: TODA requisição ao portal passa por aqui.
 *
 * - Concorrência 1: uma requisição por vez (ordem de aplicação garantida, `Remaining` coerente).
 * - Intervalo mínimo entre requisições, ajustado pelos cabeçalhos, sem rajadas e nunca mais que
 *   `ritmoMaximo` (10 req/s). O limite e o `Reset` são lidos a cada resposta, porque o portal já
 *   mudou de 20 para 40 durante a semana: nada fica fixo no código.
 *     limite  = X-RateLimit-Limit (o último visto): o tamanho da cota
 *     janela  = maior X-RateLimit-Reset recente. No portal real (sonda de 06/12) o `Reset` NÃO é a
 *               contagem regressiva de uma janela fixa: é o tempo até a cota encher de novo, ~1,5 s
 *               por pedido usado (a cota se recompõe a ~40 por minuto). Se o valor parecer uma
 *               data Unix, é convertido; tem teto de 60 s, para um valor absurdo não travar o coletor.
 *     ritmo   = min(10, fracao × limite / janela)   →   intervalo entre requisições = 1 / ritmo
 *   Como o `Reset` cresce com o uso, o ritmo cai até igualar a recomposição da cota: em regime, o
 *   coletor anda na vazão sustentável do portal (~0,67 req/s) com `fracao` (metade) da cota sempre
 *   guardada. Se outro cliente gastar a cota, o `Reset` sobe e o coletor cede sozinho.
 * - Antes de conhecer os cabeçalhos (as rotas /auth e /conta não os mandam), usa um ritmo
 *   inicial conservador.
 * - Se `Remaining` ficar baixo (outro cliente, como o navegador da equipe, gastando a mesma
 *   cota), pausa até o `Reset`.
 * - `pausar` (usado no 429) segura TODAS as requisições, não só a que levou o 429.
 */
import { ErroEncerrando } from "./erros.ts";
import type { Log } from "./log.ts";
import { dormir, duracao } from "./tempo.ts";

export interface OpcoesLimitador {
  /** Fração do limite anunciado que nos permitimos usar. Padrão 0,5. */
  fracao?: number;
  /** Ritmo antes de ler qualquer cabeçalho, em requisições por segundo. Padrão 2. */
  ritmoInicial?: number;
  /** Quantos `Reset` recentes entram na estimativa da janela. Padrão 20. */
  amostrasJanela?: number;
  /** Teto absoluto do ritmo, em requisições por segundo, qualquer que seja o limite anunciado. Padrão 10. */
  ritmoMaximo?: number;
  /** Encerramento: as esperas terminam e nenhuma requisição nova começa. */
  sinal?: AbortSignal;
}

/** Teto do `X-RateLimit-Reset` lido (segundos): um valor absurdo não pode travar o coletor. */
export const MAX_RESET_S = 60;

export class Limitador {
  readonly #log: Log;
  readonly #fracao: number;
  readonly #ritmoInicial: number;
  readonly #amostras: number;
  readonly #ritmoMaximo: number;
  readonly #sinal: AbortSignal | undefined;
  #fila: Promise<void> = Promise.resolve();
  #proximoEm = 0;
  #pausaAte = 0;
  #resets: number[] = [];
  #ritmoAnunciado = 0;
  /** Último `X-RateLimit-Limit` visto (`null` antes do primeiro). */
  limite: number | null = null;
  /** Janela estimada, em segundos. */
  janelaS: number | null = null;

  constructor(log: Log, opcoes: OpcoesLimitador = {}) {
    this.#log = log;
    this.#fracao = opcoes.fracao ?? 0.5;
    this.#ritmoInicial = opcoes.ritmoInicial ?? 2;
    this.#amostras = opcoes.amostrasJanela ?? 20;
    this.#ritmoMaximo = opcoes.ritmoMaximo ?? 10;
    this.#sinal = opcoes.sinal;
  }

  /** Requisições por segundo permitidas agora. */
  get ritmo(): number {
    if (this.limite === null || this.janelaS === null) return Math.min(this.#ritmoInicial, this.#ritmoMaximo);
    return Math.min(this.#ritmoMaximo, (this.#fracao * this.limite) / this.janelaS);
  }

  /** Intervalo mínimo entre o início de duas requisições, em ms. */
  get intervaloMs(): number {
    return 1000 / this.ritmo;
  }

  /** Executa `fn` sozinho (concorrência 1), respeitando o ritmo e as pausas. */
  async executar<T>(fn: () => Promise<T>): Promise<T> {
    const anterior = this.#fila;
    let liberar!: () => void;
    this.#fila = new Promise<void>((r) => (liberar = r));
    await anterior;
    try {
      // Laço: uma pausa pode ser estendida enquanto se espera.
      for (;;) {
        if (this.#sinal?.aborted) throw new ErroEncerrando();
        const espera = Math.max(this.#proximoEm, this.#pausaAte) - Date.now();
        if (espera <= 0) break;
        await dormir(espera, this.#sinal);
      }
      const inicio = Date.now();
      try {
        return await fn();
      } finally {
        // Calculado depois: os cabeçalhos desta resposta podem ter mudado o ritmo.
        this.#proximoEm = inicio + this.intervaloMs;
      }
    } finally {
      liberar();
    }
  }

  /** Segura todas as requisições por `ms` (429, `Remaining` baixo). */
  pausar(ms: number): void {
    this.#pausaAte = Math.max(this.#pausaAte, Date.now() + ms);
  }

  /** Lê `X-RateLimit-*` de uma resposta e ajusta o ritmo. */
  observar(cabecalhos: Headers): void {
    const limite = inteiro(cabecalhos.get("x-ratelimit-limit"));
    const restante = inteiro(cabecalhos.get("x-ratelimit-remaining"));
    const reset = segundosAteReset(cabecalhos.get("x-ratelimit-reset"));
    if (limite !== null && limite > 0) this.limite = limite;
    if (reset !== null && reset > 0) {
      this.#resets.push(reset);
      if (this.#resets.length > this.#amostras) this.#resets.shift();
      this.janelaS = Math.max(...this.#resets);
    }
    const ritmo = this.ritmo;
    if (this.limite !== null && this.janelaS !== null && Math.abs(ritmo - this.#ritmoAnunciado) > 1e-9) {
      this.#ritmoAnunciado = ritmo;
      this.#log(
        "limite",
        `cota de ${this.limite} requisições, ~${this.janelaS} s para recompor: ritmo ajustado para ` +
          `${ritmo.toFixed(1).replace(".", ",")} req/s (${Math.round(this.#fracao * 100)}% da cota nesse tempo)`,
      );
    }
    if (limite !== null && restante !== null && reset !== null && restante <= Math.max(1, Math.floor(limite * 0.1))) {
      const ms = Math.ceil(reset * 1000);
      if (Date.now() + ms > this.#pausaAte) {
        this.#log("limite", `restam ${restante} de ${limite} na cota: pausa de ${duracao(ms)}, até ela encher (Reset)`);
      }
      this.pausar(ms);
    }
  }
}

function inteiro(texto: string | null): number | null {
  if (texto === null || !/^\s*\d+(\.\d+)?\s*$/.test(texto)) return null;
  return Number(texto);
}

/** `X-RateLimit-Reset` em segundos até o reinício, com teto de 60 s. Aceita também data Unix (segundos). */
export function segundosAteReset(texto: string | null): number | null {
  const n = inteiro(texto);
  if (n === null) return null;
  return Math.min(MAX_RESET_S, n > 1e9 ? Math.max(0, n - Date.now() / 1000) : n);
}
