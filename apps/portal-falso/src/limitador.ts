/**
 * Limite de requisições por janela fixa, contado por chave (endereço do cliente).
 * Usa o relógio do protocolo, então no modo manual a janela só reinicia com `controle.avancar`.
 */
import { Rng } from "./rng.ts";

export interface ConfigLimite {
  /** Requisições permitidas por janela. */
  max: number;
  /** Duração da janela, em ms. */
  janelaMs: number;
}

/**
 * Janela que muda com o tempo (o real variou de ~2 s a ~13 s no mesmo dia, sempre com limite 40).
 * A cada `mudaACadaMs` sorteia-se (com a semente, reproduzível) uma duração entre `minMs` e `maxMs`;
 * a janela que abre nesse período dura isso. Uma janela já aberta termina como começou, para os
 * cabeçalhos `X-RateLimit-*` continuarem coerentes.
 */
export interface JanelaVariavel {
  minMs: number;
  maxMs: number;
  mudaACadaMs: number;
}

export function validarJanelaVariavel(j: JanelaVariavel): JanelaVariavel {
  const ok = [j.minMs, j.maxMs, j.mudaACadaMs].every((n) => typeof n === "number" && Number.isFinite(n) && n > 0);
  if (!ok || j.maxMs < j.minMs) {
    throw new RangeError("janelaVariavel inválida: minMs, maxMs e mudaACadaMs precisam ser positivos e maxMs >= minMs.");
  }
  return { minMs: j.minMs, maxMs: j.maxMs, mudaACadaMs: j.mudaACadaMs };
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
  readonly #janelas = new Map<string, { inicio: number; duracao: number; usadas: number }>();
  readonly #semente: number;
  #variavel: (JanelaVariavel & { origem: number }) | null = null;

  constructor(config: ConfigLimite, agora: () => number, semente = 0) {
    this.config = { ...config };
    this.#agora = agora;
    this.#semente = semente;
  }

  /** Liga (ou, com `null`, desliga) a janela variável. Reinicia as contagens; o ciclo conta daqui. */
  definirJanelaVariavel(j: JanelaVariavel | null): void {
    this.#variavel = j ? { ...validarJanelaVariavel(j), origem: this.#agora() } : null;
    this.reiniciar();
  }

  get janelaVariavel(): JanelaVariavel | null {
    const v = this.#variavel;
    return v ? { minMs: v.minMs, maxMs: v.maxMs, mudaACadaMs: v.mudaACadaMs } : null;
  }

  /** Duração da janela que abriria agora (ms): a fixa, ou a sorteada para o período atual. */
  janelaAtualMs(): number {
    const v = this.#variavel;
    if (!v) return this.config.janelaMs;
    const periodo = Math.floor((this.#agora() - v.origem) / v.mudaACadaMs);
    const rng = new Rng((this.#semente + Math.imul(periodo + 1, 2654435761)) >>> 0);
    rng.proximo(); // descarta o primeiro valor: sementes vizinhas dão sorteios parecidos
    return Math.round(rng.real(v.minMs, v.maxMs));
  }

  /** Conta uma tentativa para `chave` e diz se cabe. */
  registrar(chave: string): ResultadoLimite {
    const agora = this.#agora();
    let j = this.#janelas.get(chave);
    if (!j || agora - j.inicio >= j.duracao) {
      j = { inicio: agora, duracao: this.janelaAtualMs(), usadas: 0 };
      this.#janelas.set(chave, j);
      if (this.#janelas.size > 1000) {
        for (const [k, v] of this.#janelas) if (agora - v.inicio >= v.duracao) this.#janelas.delete(k);
      }
    }
    j.usadas++;
    return {
      permitido: j.usadas <= this.config.max,
      limite: this.config.max,
      restante: Math.max(0, this.config.max - j.usadas),
      resetSegundos: Math.max(1, Math.ceil((j.inicio + j.duracao - agora) / 1000)),
    };
  }

  /** Esquece as contagens (usado quando os testes reconfiguram o limite). */
  reiniciar(): void {
    this.#janelas.clear();
  }
}
