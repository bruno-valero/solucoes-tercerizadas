/** Esperas interrompíveis, backoff com jitter e formatação de durações para os logs. */

/** Espera `ms`, ou menos se `sinal` for abortado (encerramento gracioso). Nunca rejeita. */
export function dormir(ms: number, sinal?: AbortSignal): Promise<void> {
  return new Promise((resolver) => {
    if (sinal?.aborted || !(ms > 0)) return resolver();
    const fim = () => {
      clearTimeout(t);
      sinal?.removeEventListener("abort", fim);
      resolver();
    };
    // setTimeout aceita no máximo ~24,8 dias; acima disso dispararia na hora.
    const t = setTimeout(fim, Math.min(ms, 2 ** 31 - 1));
    sinal?.addEventListener("abort", fim, { once: true });
  });
}

/**
 * Backoff exponencial com jitter ("equal jitter"): metade fixa, metade sorteada.
 * `tentativa` começa em 1. O jitter evita que reinícios simultâneos batam no portal juntos.
 */
export function backoff(tentativa: number, baseMs: number, tetoMs: number, sorteio: () => number = Math.random): number {
  const exp = Math.min(tetoMs, baseMs * 2 ** Math.max(0, tentativa - 1));
  return Math.round(exp / 2 + (sorteio() * exp) / 2);
}

/** `1500` → `1,5 s`; `90000` → `1 min 30 s`. */
export function duracao(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
  const min = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return s ? `${min} min ${s} s` : `${min} min`;
}

/** Horário local `HH:MM:SS`, para dizer "até quando" nos logs. */
export function hora(d: Date | number): string {
  return new Date(d).toLocaleTimeString("pt-BR", { hour12: false });
}
