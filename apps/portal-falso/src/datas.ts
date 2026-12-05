/**
 * Datas no formato do portal real: `2026-12-04T19:25:27-03:00` (sempre -03:00, sem milissegundos)
 * e datas simples `2026-12-07`. Todo o portal falso trabalha em milissegundos desde a época
 * (UTC) e só formata na borda.
 */

const OFFSET_MS = -3 * 3_600_000;

export const DIA_MS = 86_400_000;

const dois = (n: number) => String(n).padStart(2, "0");

/** `2026-12-04T19:25:27-03:00`. Trunca os milissegundos. */
export function formatarDataHora(ms: number): string {
  const d = new Date(Math.floor(ms / 1000) * 1000 + OFFSET_MS);
  return (
    `${d.getUTCFullYear()}-${dois(d.getUTCMonth() + 1)}-${dois(d.getUTCDate())}` +
    `T${dois(d.getUTCHours())}:${dois(d.getUTCMinutes())}:${dois(d.getUTCSeconds())}-03:00`
  );
}

/** Data simples no fuso -03:00: `2026-12-07`. */
export function formatarData(ms: number): string {
  return formatarDataHora(ms).slice(0, 10);
}

/** Soma dias de calendário a uma data simples (`2026-12-04` + 3 = `2026-12-07`). */
export function somarDias(data: string, dias: number): string {
  const [a, m, d] = data.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

const PADRAO =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/**
 * Interpreta o valor de `atualizado_desde` como o portal real (validado):
 * - ISO com fuso (`2026-12-04T21:14:00-03:00`);
 * - sem fuso, lido como -03:00 (`2026-12-04T21:14:00`);
 * - UTC com `Z`;
 * - só minutos (`2026-12-04T21:14`, o que a tela envia).
 * Aceita também só a data (`2026-12-04`, meia-noite em -03:00) e o `+` do fuso que
 * chegou como espaço por falta de codificação na URL. Devolve `null` se não entender.
 */
export function interpretarDataHora(texto: string): number | null {
  const normalizado = texto.trim().replace(/(T[\d:.]+) (\d{2}:?\d{2})$/, "$1+$2");
  const m = PADRAO.exec(normalizado);
  if (!m) return null;
  const [, a, mes, d, h = "0", min = "0", s = "0", tz] = m;
  const [ano, mm, dd, hh, mi, ss] = [a, mes, d, h, min, s].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59) return null;
  const utc = Date.UTC(ano, mm - 1, dd, hh, mi, ss);
  if (new Date(utc).getUTCDate() !== dd) return null;
  let offsetMin = -180;
  if (tz) {
    if (tz.toUpperCase() === "Z") offsetMin = 0;
    else {
      const sinal = tz.startsWith("-") ? -1 : 1;
      const digitos = tz.slice(1).replace(":", "");
      const oh = Number(digitos.slice(0, 2));
      const om = Number(digitos.slice(2) || "0");
      offsetMin = sinal * (oh * 60 + om);
    }
  }
  return utc - offsetMin * 60_000;
}

/** Os quatro formatos de `atualizado_desde` validados no portal real (`amostras-api/validacao`). */
const FORMATOS_ESTRITOS = [
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/, // ISO com fuso
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/, // sem fuso (lido como -03:00)
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, // UTC com Z
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, // só minutos (o que a tela envia)
];

/**
 * Como `interpretarDataHora`, mas aceita SÓ os 4 formatos validados no portal real. Tudo o mais
 * (data simples, milissegundos, `z` minúsculo, fuso sem dois-pontos, `+` virado em espaço pela
 * falta de codificação na URL) devolve `null`. Não se sabe se o real aceita esses outros formatos;
 * o modo estrito serve para o coletor não depender deles.
 */
export function interpretarDataHoraEstrita(texto: string): number | null {
  if (!FORMATOS_ESTRITOS.some((f) => f.test(texto))) return null;
  return interpretarDataHora(texto);
}
