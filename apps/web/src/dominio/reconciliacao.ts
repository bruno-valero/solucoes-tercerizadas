/**
 * Domínio: como a página Sincronização mostra a reconciliação (a varredura que relê a lista
 * inteira do portal). Sem React e sem HTTP: recebe o estado que a API informou e devolve a visão
 * pronta (estado do botão, textos, progresso), testada em `test/reconciliacao.test.ts`.
 *
 * Fases do pedido, na ordem em que o botão decide (a primeira que valer):
 * 1. `enviando`: o clique está a caminho da API;
 * 2. `em_andamento`: há varredura em andamento (etapa não nula);
 * 3. `aguardando`: há pedido mais novo que o início da última varredura; o coletor ainda não o atendeu;
 * 4. `carga_em_andamento`: a carga inicial não terminou (a varredura só vem depois dela);
 * 5. `livre`: pode pedir.
 * A fase vem só do estado do servidor (mais o clique em voo), então recarregar a página ou abrir
 * outra aba mostra o mesmo acompanhamento.
 */
import { ETAPAS_VARREDURA } from "@rotacerta/contratos/api";
import { formatarInteiro } from "../formato.ts";

/** O que a interface precisa saber da reconciliação (estrutural: não depende do formato do HTTP). */
export interface EstadoDaReconciliacao {
  em_andamento: boolean;
  etapa: string | null;
  varredura_offset: number | null;
  total_inicial: number | null;
  percentual: number | null;
  varredura_iniciada_em: string | null;
  ultima_em: string | null;
  pedido_em: string | null;
  pedido_pendente: boolean;
  resumo: {
    entregas: number | null;
    divergencias: number | null;
    candidatas: number | null;
    ausentes_marcadas: number | null;
    painel_confere: boolean | null;
    duracao_s: number | null;
  } | null;
}

export interface ContextoDaReconciliacao {
  /** Relógio do servidor, em ms. */
  agora: number;
  /** A carga inicial (fase A) terminou. */
  cargaConcluida: boolean;
  /** O clique em "Reconciliar agora" está a caminho da API. */
  enviando: boolean;
  /** O último clique recente não foi registrado (a API já tinha um pedido com menos de 30 s). */
  recusado?: boolean;
}

export type FaseDoPedido = "enviando" | "em_andamento" | "aguardando" | "carga_em_andamento" | "livre";
export type TomDaReconciliacao = "neutro" | "info" | "ok" | "alerta" | "erro";

/** Depois deste tempo com o pedido sem ser atendido, o texto explica a espera. */
export const DEMORA_DO_PEDIDO_MS = 90_000;

export const TEXTO_DO_PEDIDO_ENVIADO = "Pedido enviado; o coletor começa no próximo passo.";

/** Texto curto da ajuda do bloco (o tooltip). */
export const EXPLICACAO_DA_RECONCILIACAO =
  "Relê a lista inteira para pegar mudanças que o portal não sinaliza e entregas removidas.";

const ETAPAS = new Map<string, { numero: number; rotulo: string; explicacao: string }>([
  ["lendo", { numero: 1, rotulo: "Lendo a lista de entregas", explicacao: "Percorre as páginas da lista do portal e compara cada entrega com a que está na base." }],
  ["candidatas", { numero: 2, rotulo: "Conferindo entregas que sumiram da lista", explicacao: "Consulta o detalhe das entregas que a varredura não viu, para saber se o portal as removeu." }],
  ["painel", { numero: 3, rotulo: "Conferindo as contagens com o painel", explicacao: "Compara a contagem por status da base com a do painel do portal." }],
]);

export function faseDoPedido(r: EstadoDaReconciliacao, c: ContextoDaReconciliacao): FaseDoPedido {
  if (c.enviando) return "enviando";
  if (r.em_andamento) return "em_andamento";
  if (r.pedido_pendente) return "aguardando";
  if (!c.cargaConcluida) return "carga_em_andamento";
  return "livre";
}

export interface BotaoDeReconciliar {
  rotulo: string;
  desabilitado: boolean;
}

export interface AndamentoDaVarredura {
  /** "Etapa 1 de 3", ou nulo para uma etapa que esta versão não conhece. */
  numero: string | null;
  rotulo: string;
  explicacao: string;
  /** Progresso da leitura; nulo se o total ainda é desconhecido ou depois da leitura. */
  progresso: { texto: string; percentual: number } | null;
  /** Início da varredura (ISO), para "há X". */
  iniciada_em: string | null;
}

export interface LinhaDoResumo {
  texto: string;
  tom: TomDaReconciliacao;
}

export interface UltimaVarredura {
  /** Fim da última varredura completa (ISO); nulo se nunca houve. */
  concluida_em: string | null;
  duracao: string | null;
  resumo: LinhaDoResumo[];
  /** Quando não há o que listar (nunca houve varredura, ou o coletor não gravou o resumo). */
  vazio: string | null;
  /** A última varredura concluída atendeu o pedido da interface. */
  atendeu_pedido: boolean;
}

export interface VisaoDaReconciliacao {
  fase: FaseDoPedido;
  botao: BotaoDeReconciliar;
  /** Mensagem sob o botão (o que está acontecendo ou por que ele está desligado). */
  mensagem: { texto: string; tom: TomDaReconciliacao } | null;
  andamento: AndamentoDaVarredura | null;
  ultima: UltimaVarredura;
}

const plural = (n: number, singular: string, pluralTexto: string) => `${formatarInteiro(n)} ${n === 1 ? singular : pluralTexto}`;

/** Segundos em texto curto: "42 s", "3 min 05 s". */
export function formatarDuracao(segundos: number): string {
  const s = Math.max(0, Math.round(segundos));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  const resto = s % 60;
  if (min < 60) return resto === 0 ? `${min} min` : `${min} min ${String(resto).padStart(2, "0")} s`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

function descreverAndamento(r: EstadoDaReconciliacao): AndamentoDaVarredura | null {
  if (!r.em_andamento) return null;
  const etapa = r.etapa === null ? undefined : ETAPAS.get(r.etapa);
  let progresso: AndamentoDaVarredura["progresso"] = null;
  if (r.etapa === "lendo" && r.total_inicial !== null && r.total_inicial > 0 && r.percentual !== null) {
    const atual = Math.min(r.varredura_offset ?? 0, r.total_inicial);
    progresso = {
      texto: `${formatarInteiro(atual)} de ${formatarInteiro(r.total_inicial)} (${String(r.percentual).replace(".", ",")}%)`,
      percentual: r.percentual,
    };
  }
  return {
    numero: etapa ? `Etapa ${etapa.numero} de ${ETAPAS_VARREDURA.length}` : null,
    rotulo: etapa?.rotulo ?? (r.etapa ? `Etapa ${r.etapa}` : "Varredura em andamento"),
    explicacao: etapa?.explicacao ?? "Etapa informada pelo coletor.",
    progresso,
    iniciada_em: r.varredura_iniciada_em,
  };
}

function descreverResumo(r: EstadoDaReconciliacao): UltimaVarredura {
  const resumo = r.resumo;
  const atendeu = r.pedido_em !== null && r.ultima_em !== null && Date.parse(r.ultima_em) >= Date.parse(r.pedido_em);
  const base = { concluida_em: r.ultima_em, atendeu_pedido: atendeu };
  if (r.ultima_em === null) {
    return { ...base, duracao: null, resumo: [], vazio: "Nenhuma varredura foi concluída ainda." };
  }
  if (resumo === null) {
    return { ...base, duracao: null, resumo: [], vazio: "O coletor não registrou o resumo desta varredura." };
  }
  const linhas: LinhaDoResumo[] = [];
  if (resumo.entregas !== null) linhas.push({ texto: `${plural(resumo.entregas, "entrega lida", "entregas lidas")}`, tom: "neutro" });
  if (resumo.divergencias !== null) {
    linhas.push(resumo.divergencias === 0
      ? { texto: "nenhuma divergência com a base", tom: "ok" }
      : { texto: `${plural(resumo.divergencias, "divergência encontrada e atualizada", "divergências encontradas e atualizadas")}`, tom: "info" });
  }
  if (resumo.candidatas !== null) {
    linhas.push({
      texto: resumo.candidatas === 0
        ? "nenhuma entrega sumiu da lista"
        : `${plural(resumo.candidatas, "entrega sumiu da lista e foi conferida", "entregas sumiram da lista e foram conferidas")}`,
      tom: "neutro",
    });
  }
  if (resumo.ausentes_marcadas !== null) {
    linhas.push(resumo.ausentes_marcadas === 0
      ? { texto: "nenhuma marcada como ausente", tom: "ok" }
      : { texto: `${plural(resumo.ausentes_marcadas, "marcada como ausente no portal", "marcadas como ausentes no portal")}`, tom: "alerta" });
  }
  if (resumo.painel_confere !== null) {
    linhas.push(resumo.painel_confere
      ? { texto: "contagens conferem com o painel", tom: "ok" }
      : { texto: "contagens diferentes do painel", tom: "alerta" });
  }
  return {
    ...base,
    duracao: resumo.duracao_s === null ? null : formatarDuracao(resumo.duracao_s),
    resumo: linhas,
    vazio: linhas.length === 0 ? "O resumo desta varredura veio sem números." : null,
  };
}

function descreverMensagem(
  fase: FaseDoPedido, r: EstadoDaReconciliacao, c: ContextoDaReconciliacao,
): VisaoDaReconciliacao["mensagem"] {
  switch (fase) {
    case "enviando":
      return { texto: "Enviando o pedido…", tom: "info" };
    case "em_andamento":
      return { texto: "Há uma varredura em andamento; o botão volta quando ela terminar.", tom: "info" };
    case "aguardando": {
      const espera = r.pedido_em === null ? 0 : c.agora - Date.parse(r.pedido_em);
      if (!c.cargaConcluida) return { texto: "Pedido registrado; o coletor começa depois da carga inicial.", tom: "info" };
      if (espera >= DEMORA_DO_PEDIDO_MS) {
        return {
          texto: `${TEXTO_DO_PEDIDO_ENVIADO} Ainda não começou: a varredura tem a menor prioridade e espera o coletor ficar livre (ou ele pode estar em espera ou parado).`,
          tom: "alerta",
        };
      }
      return { texto: TEXTO_DO_PEDIDO_ENVIADO, tom: "info" };
    }
    case "carga_em_andamento":
      return { texto: "A carga inicial ainda não terminou; a reconciliação vem depois dela.", tom: "neutro" };
    case "livre": {
      if (c.recusado) return { texto: "A API só aceita um pedido a cada 30 s e já havia um recente. Tente de novo em instantes.", tom: "alerta" };
      // Pedido já atendido ou que não terminou: diz qual dos dois.
      if (r.pedido_em === null) return null;
      const atendido = r.ultima_em !== null && Date.parse(r.ultima_em) >= Date.parse(r.pedido_em);
      if (atendido) return { texto: "O último pedido foi atendido: a varredura terminou.", tom: "ok" };
      if (r.varredura_iniciada_em !== null && Date.parse(r.varredura_iniciada_em) >= Date.parse(r.pedido_em)) {
        return { texto: "A varredura pedida começou e não terminou. Veja os alertas e os logs do coletor; é possível pedir de novo.", tom: "alerta" };
      }
      return null;
    }
  }
}

export function visaoDaReconciliacao(r: EstadoDaReconciliacao, c: ContextoDaReconciliacao): VisaoDaReconciliacao {
  const fase = faseDoPedido(r, c);
  const botao: BotaoDeReconciliar = {
    enviando: { rotulo: "Enviando…", desabilitado: true },
    em_andamento: { rotulo: "Reconciliando…", desabilitado: true },
    aguardando: { rotulo: "Pedido enviado", desabilitado: true },
    carga_em_andamento: { rotulo: "Reconciliar agora", desabilitado: true },
    livre: { rotulo: "Reconciliar agora", desabilitado: false },
  }[fase];
  return {
    fase,
    botao,
    mensagem: descreverMensagem(fase, r, c),
    andamento: descreverAndamento(r),
    ultima: descreverResumo(r),
  };
}
