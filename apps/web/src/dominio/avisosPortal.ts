/**
 * Domínio: quando e como a faixa de aviso do portal aparece. Sem React, sem HTTP: recebe os
 * avisos que a API informou e devolve as faixas a mostrar (testado em `test/`).
 *
 * Todas as faixas levam o mesmo título e explicam a causa provável e a CONSEQUÊNCIA, que depende
 * da rota (docs/modelo/rotas.md, tabela "Rota fora"):
 * - `mudanca_no_portal` (alerta do coletor): vermelha; os dados podem estar velhos.
 * - `falha_tecnica` (rota `falhando` há mais de 60 s, calculada pela API a partir de `saude_rotas`):
 *   `lista` vermelha; `detalhe` amarela; `conta` amarela; `login` e `renovar` juntas, vermelha
 *   (a sincronização para quando a sessão expirar), só uma delas, amarela; `painel` sem faixa.
 * - `portal_descontinuacao` (alerta do coletor): amarela.
 * - No máximo uma faixa por rota: se a rota tem mudança técnica e falha, só a mudança aparece.
 * - A faixa existe enquanto o aviso existe; a API deixa de enviá-lo quando o alerta é resolvido
 *   ou a rota volta a `ok`, e a faixa some.
 */

import type { SincronizacaoApi } from "@rotacerta/contratos/api";

/** O que a interface precisa saber de um aviso do portal (estrutural: não depende do formato do HTTP). */
export interface AvisoPortal {
  id: number;
  tipo: string;
  rota: string | null;
  evidencia: string | null;
  /** Alerta: desde quando os dados podem estar velhos. Falha: desde quando a rota falha (ISO). */
  desde: string;
  /** Só em `falha_tecnica`. */
  ultimo_sucesso_em?: string | null;
  ultimo_erro?: string | null;
}

export interface Faixa {
  /** Chave estável para o React. */
  chave: string;
  /** `erro` = vermelha; `alerta` = amarela. */
  gravidade: "erro" | "alerta";
  titulo: string;
  texto: string;
}

export const TITULO_FAIXA = "Falha ou mudança técnica no portal";

const descreverRota = (rota: string | null) => (rota ? `rota ${rota}` : "rota não identificada");

/** Causa provável: o último erro registrado, curto, quando há. */
const causa = (a: AvisoPortal) => (a.ultimo_erro ? ` (último erro: ${a.ultimo_erro.length > 160 ? `${a.ultimo_erro.slice(0, 160)}…` : a.ultimo_erro})` : "");

/** Instante desde o qual o dado da rota está velho: o último sucesso, ou o início da falha se nunca houve. */
const velhoDesde = (a: AvisoPortal) => a.ultimo_sucesso_em ?? a.desde;

const maisTarde = (x: string, y: string) => (Date.parse(x) >= Date.parse(y) ? x : y);

type Hora = (iso: string) => string;

/** Faixa de uma rota que falha (exceto login/renovar, tratados em conjunto). */
function faixaDeFalha(a: AvisoPortal, hora: Hora): Omit<Faixa, "chave" | "titulo"> | null {
  const desde = hora(a.desde);
  const velho = hora(velhoDesde(a));
  switch (a.rota) {
    case "lista":
      return {
        gravidade: "erro",
        texto: `A rota da lista está falhando desde ${desde}${causa(a)}. Mudanças e entregas novas não estão chegando; a lista pode estar desatualizada desde ${velho}.`,
      };
    case "detalhe":
      return {
        gravidade: "alerta",
        texto: `A rota do detalhe está falhando desde ${desde}${causa(a)}. Os históricos de entregas que mudaram podem estar incompletos desde ${velho}; status e demais campos seguem atualizados pela lista.`,
      };
    case "conta":
      return {
        gravidade: "alerta",
        texto: `A rota da conta está falhando desde ${desde}${causa(a)}. O estado da conta não está confirmado desde ${velho}.`,
      };
    default:
      return null; // painel (só afeta a conferência de contagens) e rotas desconhecidas: sem faixa
  }
}

/** Faixas a mostrar: vermelhas primeiro. Tipos e rotas desconhecidos não geram faixa. */
export function faixasDoPortal(avisos: readonly AvisoPortal[], formatarHora: Hora): Faixa[] {
  const faixas: Faixa[] = [];
  const base = { titulo: TITULO_FAIXA };

  const mudancas = avisos.filter((a) => a.tipo === "mudanca_no_portal");
  const rotasComMudanca = new Set(mudancas.map((a) => a.rota).filter((r): r is string => r !== null));

  for (const a of mudancas) {
    faixas.push({
      ...base,
      chave: `mudanca-${a.id}`,
      gravidade: "erro",
      texto:
        `O portal parece ter mudado algo técnico (${descreverRota(a.rota)}${a.evidencia ? `: ${a.evidencia}` : ""}). ` +
        `Os dados podem estar desatualizados desde ${formatarHora(a.desde)}. É preciso estudar a mudança.`,
    });
  }

  // Falhas persistentes: uma faixa por rota; a mudança técnica da mesma rota tem prioridade.
  const falhas = avisos.filter((a) => a.tipo === "falha_tecnica" && !(a.rota && rotasComMudanca.has(a.rota)));
  const porRota = new Map(falhas.map((a) => [a.rota, a]));

  for (const a of falhas) {
    const faixa = faixaDeFalha(a, formatarHora);
    if (faixa) faixas.push({ ...base, chave: `falha-${a.rota}`, ...faixa });
  }

  const login = porRota.get("login");
  const renovar = porRota.get("renovar");
  if (login && renovar) {
    const desde = formatarHora(maisTarde(login.desde, renovar.desde));
    const velho = formatarHora(maisTarde(velhoDesde(login), velhoDesde(renovar)));
    faixas.push({
      ...base,
      chave: "falha-login-renovar",
      gravidade: "erro",
      texto: `As rotas de login e de renovação da sessão estão falhando desde ${desde}${causa(login)}. Se a sessão expirar, a sincronização para; os dados podem ficar desatualizados a partir de ${velho}.`,
    });
  } else if (login) {
    faixas.push({
      ...base,
      chave: "falha-login",
      gravidade: "alerta",
      texto: `A rota de login está falhando desde ${formatarHora(login.desde)}${causa(login)}. Enquanto a renovação da sessão funcionar, a sincronização continua; se ela também falhar, os dados ficarão desatualizados.`,
    });
  } else if (renovar) {
    faixas.push({
      ...base,
      chave: "falha-renovar",
      gravidade: "alerta",
      texto: `A rota de renovação da sessão está falhando desde ${formatarHora(renovar.desde)}${causa(renovar)}. O login serve de alternativa (com limite de tentativas); a sincronização continua.`,
    });
  }

  for (const a of avisos.filter((x) => x.tipo === "portal_descontinuacao")) {
    faixas.push({
      ...base,
      chave: `descontinuacao-${a.id}`,
      gravidade: "alerta",
      texto: `O portal anunciou a descontinuação de ${a.rota ? descreverRota(a.rota) : "um recurso"}${a.evidencia ? ` (${a.evidencia})` : ""}. Planeje a adaptação.`,
    });
  }

  return faixas.sort((x, y) => Number(y.gravidade === "erro") - Number(x.gravidade === "erro"));
}

/** Avisos compactos para dados que dependem da lista e, no detalhe, dos históricos. */
export function avisosDaSincronizacao(dados: Pick<SincronizacaoApi, "avisos_portal" | "rotas"> | undefined) {
  const avisos = dados?.avisos_portal ?? [];
  function avisoDaRota(rota: "lista" | "detalhe", nome: string): string | null {
    const mudanca = avisos.find((aviso) => aviso.tipo === "mudanca_no_portal" && aviso.rota === rota);
    if (mudanca) {
      return `Possível mudança na API ${nome}${mudanca.status ? ` (HTTP ${mudanca.status})` : ""}`;
    }

    const saude = dados?.rotas.find((r) => r.rota === rota && r.estado === "falhando");
    const falha = avisos.find((aviso) => aviso.tipo === "falha_tecnica" && aviso.rota === rota);
    if (!saude && !falha) return null;
    // O coletor registra "500 ..." ou "503 em HTML"; aceitamos também "HTTP 500".
    const erro = saude?.ultimo_erro ?? falha?.ultimo_erro;
    const status = falha?.status ?? erro?.match(/^(?:HTTP\s+)?([45]\d{2})\b/i)?.[1];
    return `Falha na consulta ${nome}${status ? ` (HTTP ${status})` : ""}`;
  }

  const mudancaGeral = avisos.some((aviso) => aviso.tipo === "mudanca_no_portal" && aviso.rota === null)
    ? "Possível mudança na API do portal"
    : null;
  const lista = [mudancaGeral, avisoDaRota("lista", "da lista do portal")].filter((aviso) => aviso !== null);
  const historico = avisoDaRota("detalhe", "dos históricos no portal");
  return { lista, entrega: historico ? [...lista, historico] : lista };
}

// Janela visual de recência. A cadência real do coletor pode ser configurada.
const JANELA_DE_RECENCIA_MS = 120_000;

export function frescorDaLista(
  dados: SincronizacaoApi | undefined,
  agora: number,
  consultaFalhou: boolean,
  listaAfetada: boolean,
): "verificando" | "desconhecido" | "carga" | "atrasado" | "sem-consulta-recente" | "consultado" {
  if (!dados) return consultaFalhou ? "desconhecido" : "verificando";
  const { coletor, carga, incremental } = dados;
  if (listaAfetada || coletor.modo === "espera" || coletor.modo === "parado") return "atrasado";
  if (consultaFalhou || !coletor.modo) return "desconhecido";
  if (!carga.concluida) return "carga";
  if (coletor.modo !== "operando" || !incremental.ultimo_ciclo_em) return "desconhecido";
  return agora - Date.parse(incremental.ultimo_ciclo_em) > JANELA_DE_RECENCIA_MS ? "sem-consulta-recente" : "consultado";
}

/** Aviso curto do cabeçalho, inclusive antes de uma falha se tornar persistente. */
export function avisoGlobalDaSincronizacao(dados: SincronizacaoApi, agora: number, consultaFalhou: boolean) {
  const avisos = avisosDaSincronizacao(dados);
  const frescor = frescorDaLista(dados, agora, consultaFalhou, avisos.lista.length > 0);
  if (frescor === "atrasado") return {
    rotulo: "Dados podem estar desatualizados",
    explicacao: avisos.lista.join(". ") || dados.coletor.motivo_modo || "O coletor está em espera ou parou. Veja o estado atual em Sincronização.",
  };
  if (frescor === "desconhecido") return {
    rotulo: "Atualização não confirmada",
    explicacao: "Ainda não foi possível confirmar uma consulta recente ao portal. Veja o estado do coletor em Sincronização.",
  };
  if (frescor === "sem-consulta-recente") return {
    rotulo: "Sem consulta recente",
    explicacao: "O último ciclo incremental registrado foi há mais de dois minutos. A base pode ainda não refletir mudanças recentes.",
  };
  const historicosAfetados = avisos.entrega.find((aviso) => !avisos.lista.includes(aviso));
  if (historicosAfetados) return { rotulo: "Históricos podem estar desatualizados", explicacao: historicosAfetados };
  if (dados.rotas.some(({ estado }) => estado === "limitada")) return {
    rotulo: "Consultas limitadas pelo portal",
    explicacao: "O portal respondeu com HTTP 429 em uma das rotas. O coletor aguarda antes de voltar a consultá-la.",
  };
  if (dados.rotas.some(({ estado }) => estado === "falhando" || estado === "lenta")) return {
    rotulo: "Instabilidade no portal",
    explicacao: "Há uma rota do portal lenta ou falhando. A página Sincronização mostra qual rota foi afetada.",
  };
  return null;
}
