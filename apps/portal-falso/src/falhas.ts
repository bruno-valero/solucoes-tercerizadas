/**
 * Falhas de requisição injetáveis (respostas de erro, lentidão, campo novo nas entregas).
 * Cada falha vale por N requisições, por uma duração (no relógio do protocolo) ou até ser desligada.
 * As mudanças nos dados (status novo, remoção etc.) ficam em `Simulacao`.
 */
import { Rng } from "./rng.ts";

export const NOMES_FALHAS = [
  "erro_429",
  "manutencao_503",
  "erro_500",
  "json_truncado",
  "latencia",
  "campo_novo",
  "servico_indisponivel_503",
  "rota_inexistente",
  "cliente_nao_suportado",
  "envelope_sem_itens",
  "descontinuacao",
  "painel_divergente",
] as const;
export type NomeFalha = (typeof NOMES_FALHAS)[number];

/** Rota que recebeu a requisição. */
export type ChaveRota = "login" | "renovar" | "sair" | "conta" | "painel" | "lista" | "detalhe" | "envio";

/** Onde a falha vale. `v2` = painel, lista e detalhe; `auth` = login, renovar e sair. */
export type Alvo = "todas" | "v2" | "auth" | ChaveRota;

export interface OpcoesFalha {
  /** Rota(s) afetada(s). Padrão: `todas`. */
  alvo?: Alvo | Alvo[];
  /** Vale para as próximas N requisições afetadas. */
  requisicoes?: number;
  /** Vale por esta duração (ms, no relógio do protocolo). */
  duracaoMs?: number;
  /**
   * `erro_500`: só o detalhe desta entrega falha (as outras respondem). Para testar uma entrega que
   * falha sempre enquanto o portal funciona. Sem ele, vale para a rota inteira.
   */
  codigo?: string;
  /** Chance de a falha ocorrer em cada requisição afetada. Padrão: 1 (`erro_500`: 0,5). */
  probabilidade?: number;
  /** `latencia`: atraso em ms (padrão 1000). */
  ms?: number;
  /** `json_truncado`: fração do corpo que chega (padrão 0,5). */
  fracao?: number;
  /** `json_truncado`: `corpo` (resposta completa, JSON inválido; padrão) ou `conexao` (corta a conexão). */
  modo?: "corpo" | "conexao";
  /** `campo_novo`: nome do campo (padrão `prioridade`). */
  nome?: string;
  /** `campo_novo`: valor fixo; sem ele, varia por entrega. */
  valor?: unknown;
  /** `descontinuacao`: valor do cabeçalho `Deprecation` (padrão `true`). */
  deprecation?: string;
  /** `painel_divergente`: status cuja contagem o painel distorce (padrão `entregue`). */
  status?: string;
  /** `painel_divergente`: quanto somar à contagem (padrão 1; pode ser negativo, nunca abaixo de 0). */
  delta?: number;
  /** `descontinuacao`: valor do cabeçalho `Sunset`, uma data HTTP (padrão `Thu, 31 Dec 2026 23:59:59 GMT`). */
  sunset?: string;
}

export interface EstadoFalha {
  nome: NomeFalha;
  opcoes: OpcoesFalha;
  /** Requisições que ainda sofrerão a falha (`null` = sem limite). */
  restantes: number | null;
  /** Fim da vigência no relógio do protocolo (`null` = sem limite). */
  ateMs: number | null;
  /** Quantas vezes já atuou. */
  vezes: number;
}

const GRUPOS: Record<string, readonly string[]> = {
  v2: ["painel", "lista", "detalhe"],
  auth: ["login", "renovar", "sair"],
};

export class Falhas {
  readonly #ativas = new Map<NomeFalha, EstadoFalha>();
  readonly #agora: () => number;
  readonly #rng: Rng;

  constructor(agora: () => number, semente: number) {
    this.#agora = agora;
    this.#rng = new Rng(semente);
  }

  ativar(nome: string, opcoes: OpcoesFalha = {}): EstadoFalha {
    if (!(NOMES_FALHAS as readonly string[]).includes(nome)) {
      throw new RangeError(`Falha desconhecida: ${nome}. Disponíveis: ${NOMES_FALHAS.join(", ")}.`);
    }
    const n = nome as NomeFalha;
    const estado: EstadoFalha = {
      nome: n,
      opcoes: { ...opcoes },
      restantes: opcoes.requisicoes ?? null,
      ateMs: opcoes.duracaoMs === undefined ? null : this.#agora() + opcoes.duracaoMs,
      vezes: 0,
    };
    this.#ativas.set(n, estado);
    return estado;
  }

  desligar(nome: string): boolean {
    return this.#ativas.delete(nome as NomeFalha);
  }

  desligarTodas(): void {
    this.#ativas.clear();
  }

  estado(): EstadoFalha[] {
    this.#expirar();
    return [...this.#ativas.values()].map((e) => ({ ...e, opcoes: { ...e.opcoes } }));
  }

  #expirar(): void {
    const agora = this.#agora();
    for (const [nome, e] of this.#ativas) if (e.ateMs !== null && agora >= e.ateMs) this.#ativas.delete(nome);
  }

  /**
   * Pergunta se a falha `nome` atua nesta requisição (`rota` é `null` para rotas inexistentes). Se atua, consome uma das N requisições
   * (quando houver contagem) e devolve as opções; senão, `null`.
   */
  consultar(nome: NomeFalha, rota: ChaveRota | null, caminho?: string): OpcoesFalha | null {
    this.#expirar();
    const e = this.#ativas.get(nome);
    if (!e) return null;
    if (e.opcoes.codigo !== undefined && !(caminho ?? "").endsWith(`/entregas/${encodeURIComponent(e.opcoes.codigo)}`)) return null;
    const alvos = [e.opcoes.alvo ?? "todas"].flat();
    const vale = alvos.some((a) => a === "todas" || (rota !== null && (a === rota || GRUPOS[a]?.includes(rota))));
    if (!vale) return null;
    const probabilidade = e.opcoes.probabilidade ?? (nome === "erro_500" ? 0.5 : 1);
    if (probabilidade < 1 && !this.#rng.chance(probabilidade)) return null;
    e.vezes++;
    if (e.restantes !== null && --e.restantes <= 0) this.#ativas.delete(nome);
    return e.opcoes;
  }
}
