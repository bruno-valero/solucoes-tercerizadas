/**
 * Política do intervalo entre ciclos do incremental: uma função PURA (sem relógio, sem banco, sem
 * aleatório implícito), isolada para poder mudar sem tocar no motor e testada sozinha.
 *
 * Ritmo adaptativo (decisão do candidato, docs/plano/sincronizacao.md):
 * - ~30 s em repouso (o próprio front-end do portal recarrega a lista a cada 30 s);
 * - ~10 s quando a interface está aberta (`atividade_interface.ativa_em` há menos de ~30 s, gravado
 *   pela API) ou quando o incremental viu mudança nos últimos ~2 min;
 * - NUNCA menos que o mínimo (10 s) entre ciclos, por mais que a interface peça;
 * - jitter só para cima (até +20%), para não bater no portal em ritmo fixo sem furar o mínimo;
 * - `MODO_COLETOR=repouso` dobra os intervalos.
 *
 * Valores por ambiente (segundos): INCREMENTAL_REPOUSO_S (30), INCREMENTAL_ATIVO_S (10),
 * INCREMENTAL_MINIMO_S (10), INTERFACE_ATIVA_JANELA_S (30), MUDANCA_RECENTE_JANELA_S (120);
 * INCREMENTAL_JITTER (0.2, fração).
 */

export type ModoRitmo = "demo" | "repouso";

export interface EntradaPolitica {
  /** Agora, em ms (o relógio é de quem chama). */
  agora: number;
  /** Quando o incremental viu a última mudança (ms), ou `null`. */
  ultimaMudancaEm: number | null;
  /** `atividade_interface.ativa_em` (ms), ou `null`. */
  interfaceAtivaEm: number | null;
  modo: ModoRitmo;
  /** Sorteio em [0, 1): injetado, para a função continuar pura. */
  sorteio: number;
}

export interface ConfigRitmo {
  repousoMs: number;
  ativoMs: number;
  minimoMs: number;
  janelaInterfaceMs: number;
  janelaMudancaMs: number;
  /** Fração máxima somada ao intervalo (0,2 = até +20%). */
  jitter: number;
}

export const RITMO_PADRAO: ConfigRitmo = {
  repousoMs: 30_000,
  ativoMs: 10_000,
  minimoMs: 10_000,
  janelaInterfaceMs: 30_000,
  janelaMudancaMs: 120_000,
  jitter: 0.2,
};

/** Há atividade: interface aberta há pouco, ou mudança vista há pouco. */
export function haAtividade(e: EntradaPolitica, c: ConfigRitmo = RITMO_PADRAO): boolean {
  const recente = (t: number | null, janela: number) => t !== null && e.agora - t < janela && e.agora - t >= -janela;
  return recente(e.interfaceAtivaEm, c.janelaInterfaceMs) || recente(e.ultimaMudancaEm, c.janelaMudancaMs);
}

/** Intervalo até o próximo ciclo, em ms. */
export function proximoIntervalo(e: EntradaPolitica, c: ConfigRitmo = RITMO_PADRAO): number {
  let base = haAtividade(e, c) ? c.ativoMs : c.repousoMs;
  if (e.modo === "repouso") base *= 2;
  const s = Math.min(Math.max(e.sorteio, 0), 1);
  return Math.max(c.minimoMs, Math.round(base * (1 + c.jitter * s)));
}

function segundos(texto: string | undefined, padraoMs: number): number {
  const n = Number(texto);
  return texto !== undefined && texto.trim() !== "" && Number.isFinite(n) && n > 0 ? n * 1000 : padraoMs;
}

/** Configuração a partir do ambiente (valores inválidos caem no padrão). */
export function ritmoDoAmbiente(env: NodeJS.ProcessEnv = process.env): ConfigRitmo {
  const jitter = Number(env.INCREMENTAL_JITTER);
  return {
    repousoMs: segundos(env.INCREMENTAL_REPOUSO_S, RITMO_PADRAO.repousoMs),
    ativoMs: segundos(env.INCREMENTAL_ATIVO_S, RITMO_PADRAO.ativoMs),
    minimoMs: segundos(env.INCREMENTAL_MINIMO_S, RITMO_PADRAO.minimoMs),
    janelaInterfaceMs: segundos(env.INTERFACE_ATIVA_JANELA_S, RITMO_PADRAO.janelaInterfaceMs),
    janelaMudancaMs: segundos(env.MUDANCA_RECENTE_JANELA_S, RITMO_PADRAO.janelaMudancaMs),
    jitter: env.INCREMENTAL_JITTER !== undefined && Number.isFinite(jitter) && jitter >= 0 && jitter <= 1 ? jitter : RITMO_PADRAO.jitter,
  };
}
