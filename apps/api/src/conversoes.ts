/** Conversões do que o postgres.js devolve para o que a API envia em JSON. */

/** `timestamptz` → ISO 8601 em UTC. */
export function iso(data: Date): string {
  return data.toISOString();
}

export function isoOuNulo(data: Date | null | undefined): string | null {
  return data ? data.toISOString() : null;
}

/** `numeric` chega como texto; o JSON leva número (valores em BRL e peso cabem folgados em um double). */
export function numeroOuNulo(valor: string | number | null | undefined): number | null {
  if (valor === null || valor === undefined) return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

/** Texto, ou nulo para qualquer outro tipo (campos do JSON do portal podem vir com tipo trocado). */
export function textoOuNulo(valor: unknown): string | null {
  return typeof valor === "string" ? valor : null;
}
