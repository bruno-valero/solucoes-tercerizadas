/**
 * Limite de requisições por janela fixa, contado por chave (endereço do cliente).
 * Usa o relógio do protocolo, então no modo manual a janela só reinicia com `controle.avancar`.
 */

export interface ConfigLimite {
  /** Requisições permitidas por janela. */
  max: number;
  /** Duração da janela, em ms. */
  janelaMs: number;
}

export interface ResultadoLimite {
  permitido: boolean;
  limite: number;
  /** Quantas ainda cabem na janela (0 quando estourou). */
  restante: number;
  /** Segundos até a janela reiniciar (inteiro, no mínimo 1), como no cabeçalho `X-RateLimit-Reset`. */
  resetSegundos: number;
}

export class Limitador {
  config: ConfigLimite;
  readonly #agora: () => number;
  readonly #janelas = new Map<string, { inicio: number; usadas: number }>();

  constructor(config: ConfigLimite, agora: () => number) {
    this.config = { ...config };
    this.#agora = agora;
  }

  /** Conta uma tentativa para `chave` e diz se cabe. */
  registrar(chave: string): ResultadoLimite {
    const agora = this.#agora();
    let j = this.#janelas.get(chave);
    if (!j || agora - j.inicio >= this.config.janelaMs) {
      j = { inicio: agora, usadas: 0 };
      this.#janelas.set(chave, j);
      if (this.#janelas.size > 1000) {
        for (const [k, v] of this.#janelas) if (agora - v.inicio >= this.config.janelaMs) this.#janelas.delete(k);
      }
    }
    j.usadas++;
    return {
      permitido: j.usadas <= this.config.max,
      limite: this.config.max,
      restante: Math.max(0, this.config.max - j.usadas),
      resetSegundos: Math.max(1, Math.ceil((j.inicio + this.config.janelaMs - agora) / 1000)),
    };
  }

  /** Esquece as contagens (usado quando os testes reconfiguram o limite). */
  reiniciar(): void {
    this.#janelas.clear();
  }
}
