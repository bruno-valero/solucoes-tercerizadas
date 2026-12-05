/**
 * Política do intervalo entre ciclos do incremental: uma função PURA (sem relógio, sem banco, sem
 * aleatório implícito), isolada para poder mudar sem tocar no motor e ser testada sozinha.
 *
 * Por ora segue o plano: `demo` 5–10 s, `repouso` 30–60 s, sorteado dentro da faixa (jitter, para
 * não bater no portal em ritmo fixo). As entradas `ultimaMudancaEm` e `interfaceAtivaEm` já fazem
 * parte da assinatura, para o ritmo adaptativo em discussão (mais rápido com mudanças recentes ou com
 * a interface aberta), mas ainda NÃO mudam o resultado; nenhum sinal da interface é lido hoje.
 *
 * Faixas configuráveis por ambiente (segundos, "mín-máx"):
 *   INCREMENTAL_DEMO_S     padrão "5-10"
 *   INCREMENTAL_REPOUSO_S  padrão "30-60"
 */

export type ModoRitmo = "demo" | "repouso";

export interface EntradaPolitica {
  /** Agora, em ms (o relógio é de quem chama). */
  agora: number;
  /** Quando o incremental viu a última mudança (ms), ou `null`. Reservado para o ritmo adaptativo. */
  ultimaMudancaEm: number | null;
  /** Último sinal de interface ativa (ms), ou `null`. Reservado; ainda não existe esse sinal. */
  interfaceAtivaEm: number | null;
  modo: ModoRitmo;
  /** Sorteio em [0, 1): injetado, para a função continuar pura. */
  sorteio: number;
}

/** Faixa [mín, máx] em ms por modo. */
export type FaixasRitmo = Record<ModoRitmo, [number, number]>;

export const FAIXAS_PADRAO: FaixasRitmo = { demo: [5_000, 10_000], repouso: [30_000, 60_000] };

/** Intervalo até o próximo ciclo, em ms. */
export function proximoIntervalo(e: EntradaPolitica, faixas: FaixasRitmo = FAIXAS_PADRAO): number {
  const [min, max] = faixas[e.modo];
  const s = Math.min(Math.max(e.sorteio, 0), 1);
  return Math.round(min + s * (max - min));
}

/** Lê uma faixa "mín-máx" em segundos (ex.: "5-10"); inválida ou vazia → `padrao`. */
export function lerFaixa(texto: string | undefined, padrao: [number, number]): [number, number] {
  const m = texto?.trim().match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
  if (!m) return padrao;
  const min = Number(m[1]) * 1000;
  const max = Number(m[2]) * 1000;
  return min > 0 && max >= min ? [min, max] : padrao;
}

/** Faixas a partir do ambiente. */
export function faixasDoAmbiente(env: NodeJS.ProcessEnv = process.env): FaixasRitmo {
  return {
    demo: lerFaixa(env.INCREMENTAL_DEMO_S, FAIXAS_PADRAO.demo),
    repouso: lerFaixa(env.INCREMENTAL_REPOUSO_S, FAIXAS_PADRAO.repouso),
  };
}
