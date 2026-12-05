/**
 * Domínio: quando e como a faixa de aviso do portal aparece. Sem React, sem HTTP: recebe os
 * alertas abertos que a API informou e devolve as faixas a mostrar (testado em `test/`).
 *
 * - `mudanca_no_portal` (algo técnico mudou; os dados podem estar velhos): faixa vermelha.
 * - `portal_descontinuacao` (o portal anunciou o fim de um recurso): faixa amarela de aviso.
 * - A faixa existe enquanto o alerta está aberto; resolvido o alerta, a API deixa de enviá-lo e ela some.
 */

/** O que a interface precisa saber de um alerta do portal (estrutural: não depende do formato do HTTP). */
export interface AvisoPortal {
  id: number;
  tipo: string;
  rota: string | null;
  evidencia: string | null;
  /** Desde quando os dados podem estar velhos (ISO). */
  desde: string;
}

export interface Faixa {
  /** Chave estável para o React. */
  chave: string;
  /** `erro` = vermelha (mudança técnica); `alerta` = amarela (aviso de descontinuação). */
  gravidade: "erro" | "alerta";
  texto: string;
}

const descreverRota = (rota: string | null) => (rota ? `rota ${rota}` : "rota não identificada");

/** Faixas a mostrar, as de mudança técnica primeiro. Tipos desconhecidos não geram faixa. */
export function faixasDoPortal(avisos: readonly AvisoPortal[], formatarHora: (iso: string) => string): Faixa[] {
  const faixas: Faixa[] = [];
  for (const a of avisos) {
    if (a.tipo === "mudanca_no_portal") {
      faixas.push({
        chave: `mudanca-${a.id}`,
        gravidade: "erro",
        texto:
          `O portal parece ter mudado algo técnico (${descreverRota(a.rota)}${a.evidencia ? `: ${a.evidencia}` : ""}). ` +
          `Os dados podem estar desatualizados desde ${formatarHora(a.desde)}. É preciso estudar a mudança.`,
      });
    } else if (a.tipo === "portal_descontinuacao") {
      faixas.push({
        chave: `descontinuacao-${a.id}`,
        gravidade: "alerta",
        texto: `O portal anunciou a descontinuação de ${a.rota ? descreverRota(a.rota) : "um recurso"}${a.evidencia ? ` (${a.evidencia})` : ""}. Planeje a adaptação.`,
      });
    }
  }
  return faixas.sort((x, y) => Number(y.gravidade === "erro") - Number(x.gravidade === "erro"));
}
