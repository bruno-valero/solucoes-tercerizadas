/** Formatação em pt-BR, no fuso de São Paulo. */
import { ROTULO_STATUS, STATUS_CONHECIDOS } from "@rotacerta/contratos/constantes";

const FUSO = "America/Sao_Paulo";
const dataCivil = new Intl.DateTimeFormat("sv-SE", {
  timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit",
});

export const dataCivilSaoPaulo = (instante: number): string => dataCivil.format(instante);

const dataHora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const dataHoraSegundos = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const reais = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const numero = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const inteiro = new Intl.NumberFormat("pt-BR");
const tempoRelativo = new Intl.RelativeTimeFormat("pt-BR", { numeric: "always" });

export const formatarDataHora = (iso: string | null | undefined): string => (iso ? dataHora.format(new Date(iso)) : "—");
export const formatarDataHoraSegundos = (iso: string | null | undefined): string => (iso ? dataHoraSegundos.format(new Date(iso)) : "—");
const hora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const formatarHoraSegundos = (iso: string): string => hora.format(new Date(iso));
export const formatarHoraMinuto = (iso: string): string =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
export const formatarReais = (v: number | null | undefined): string => (v === null || v === undefined ? "—" : reais.format(v));
export const formatarPeso = (v: number | null | undefined): string => (v === null || v === undefined ? "—" : `${numero.format(v)} kg`);
export const formatarInteiro = (v: number | null | undefined): string => (v === null || v === undefined ? "—" : inteiro.format(v));

/**
 * `previsao_entrega` é uma data sem hora ("AAAA-MM-DD"). NÃO passa por `new Date`: em UTC viraria
 * meia-noite e, no fuso -03:00, o dia anterior. Só se rearranjam as partes do texto.
 */
export function formatarData(texto: string | null | undefined): string {
  const m = texto ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (texto ?? "—");
}

/** Diferença entre o relógio do servidor da API e o do navegador, atualizada a cada resposta de /api/sincronizacao. */
let deslocamentoServidorMs = 0;
export function registrarRelogioServidor(agoraServidorIso: string): void {
  deslocamentoServidorMs = Date.parse(agoraServidorIso) - Date.now();
}
export const agoraServidor = (): number => Date.now() + deslocamentoServidorMs;

/** Idade de uma atualização em relação ao relógio do servidor. */
export function haQuanto(iso: string | null | undefined, agora: number, estilo: "curto" | "longo" = "curto"): string {
  if (!iso) return "nunca";
  const diferenca = (agora - Date.parse(iso)) / 1000;
  const s = Math.max(0, Math.round(estilo === "longo" ? Math.abs(diferenca) : diferenca));
  function rotulo(valor: number, unidade: Intl.RelativeTimeFormatUnit, abreviacao: string) {
    if (estilo === "curto") return `há ${valor} ${abreviacao}`;
    return tempoRelativo.format(diferenca > 0 ? -valor : valor, unidade);
  }
  if (estilo === "longo" && s === 0) return "agora";
  if (s < 60) return rotulo(s, "second", "s");
  if (s < 3600) return rotulo(Math.floor(s / 60), "minute", "min");
  if (s < 86400) return rotulo(Math.floor(s / 3600), "hour", "h");
  return rotulo(Math.floor(s / 86400), "day", "d");
}

const CONHECIDOS: readonly string[] = STATUS_CONHECIDOS;

export const statusConhecido = (status: string | null): boolean => status !== null && CONHECIDOS.includes(status);

/** Rótulo amigável; status que a interface não conhece aparece literal, como o portal enviou. */
export function rotuloStatus(status: string | null): string {
  if (status === null) return "—";
  return Object.hasOwn(ROTULO_STATUS, status) ? ROTULO_STATUS[status as keyof typeof ROTULO_STATUS] : status;
}

/** Ordem do filtro: ciclo de vida primeiro, depois os desconhecidos em ordem alfabética. */
export function ordenarStatus<T extends { status: string }>(itens: T[]): T[] {
  const pos = (s: string) => (CONHECIDOS.includes(s) ? CONHECIDOS.indexOf(s) : 1000);
  return [...itens].sort((a, b) => pos(a.status) - pos(b.status) || a.status.localeCompare(b.status));
}
