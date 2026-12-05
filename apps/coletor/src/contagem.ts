/**
 * Conferência da contagem por status com o painel do portal (I10, etapa 9). Funções puras.
 *
 * Divergência = `{status: local − portal}` só dos status com diferença; um status que falta num
 * dos lados vale 0. Entregas com status nulo (formato inesperado) ficam à parte, fora da conta.
 * O alerta exige a MESMA divergência (mesmos status, mesmas diferenças) em duas varreduras seguidas:
 * mudanças entre a leitura da lista e a do painel são normais e raramente se repetem iguais.
 */

export type Divergencia = Record<string, number>;

export function compararContagens(local: Record<string, number>, portal: Record<string, number>): Divergencia {
  const d: Divergencia = {};
  for (const status of [...new Set([...Object.keys(local), ...Object.keys(portal)])].sort()) {
    const diferenca = (local[status] ?? 0) - (portal[status] ?? 0);
    if (diferenca !== 0) d[status] = diferenca;
  }
  return d;
}

export function mesmaDivergencia(a: Divergencia | null | undefined, b: Divergencia | null | undefined): boolean {
  if (!a || !b) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length > 0 && ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

/** `entregue 1.745 × 1.746` (local × portal), para o log. */
export function descreverDivergencia(d: Divergencia, local: Record<string, number>, portal: Record<string, number>): string {
  const fmt = (n: number) => n.toLocaleString("pt-BR");
  return Object.keys(d)
    .map((st) => `${st} ${fmt(local[st] ?? 0)} × ${fmt(portal[st] ?? 0)}`)
    .join("; ");
}
