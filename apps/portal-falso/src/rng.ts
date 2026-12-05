/**
 * Gerador pseudoaleatório com semente (mulberry32). Mesma semente, mesma sequência:
 * é isso que torna os dados e as falhas do portal falso reproduzíveis nos testes.
 */
export class Rng {
  #estado: number;

  constructor(semente: number) {
    this.#estado = semente >>> 0;
  }

  /** Número em [0, 1). */
  proximo(): number {
    this.#estado = (this.#estado + 0x6d2b79f5) >>> 0;
    let t = this.#estado;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Inteiro em [min, max], inclusive nos dois extremos. */
  inteiro(min: number, max: number): number {
    return min + Math.floor(this.proximo() * (max - min + 1));
  }

  /** Real em [min, max). */
  real(min: number, max: number): number {
    return min + this.proximo() * (max - min);
  }

  /** Verdadeiro com a probabilidade `p` (0 a 1). */
  chance(p: number): boolean {
    return this.proximo() < p;
  }

  escolher<T>(itens: readonly T[]): T {
    return itens[Math.floor(this.proximo() * itens.length)] as T;
  }

  /** Intervalo de uma distribuição exponencial (processo de Poisson) com a média dada. */
  exponencial(media: number): number {
    return -Math.log(1 - this.proximo()) * media;
  }

  /** Texto com caracteres do alfabeto dado. */
  texto(tamanho: number, alfabeto = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"): string {
    let s = "";
    for (let i = 0; i < tamanho; i++) s += alfabeto[Math.floor(this.proximo() * alfabeto.length)];
    return s;
  }
}
