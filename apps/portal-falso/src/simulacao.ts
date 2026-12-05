/**
 * A simulação do portal: as entregas, a passagem do tempo (novas entregas e avanço pela máquina de
 * estados), as consultas que a API expõe e as mudanças de dados injetáveis.
 */
import { STATUS_EM_TRANSITO, STATUS_FINAIS } from "@rotacerta/contratos";
import { DIA_MS, formatarData, formatarDataHora, interpretarDataHora, somarDias } from "./datas.ts";
import {
  darPasso,
  gerarHistorico,
  novaEntrega,
  registroDeAmostra,
  reservarSegundo,
  sortearIntervalo,
  type Amostra,
  type ContextoGeracao,
} from "./gerador.ts";
import { aplicarOcorrencia, ressincronizarCaches, type Registro } from "./modelo.ts";
import { Rng } from "./rng.ts";

export type Ordenacao = "-criado_em" | "-atualizado_em" | "atualizado_em";

export interface OpcoesSimulacao {
  semente: number;
  /** Quantas entregas sintéticas gerar (além das das amostras). */
  totalGeradas: number;
  /** Janela do histórico gerado, em dias. */
  dias: number;
  /** Entregas reais lidas de `amostras-api/` (ver `carregarAmostras`). */
  amostras: Amostra[];
  /** Ritmo das entregas novas. 0 = não surgem entregas novas. */
  entregasPorHora: number;
  /** Intervalo entre as ocorrências de uma entrega, [min, max] em ms. */
  intervaloOcorrenciaMs: readonly [number, number];
}

/** Erro de uso da simulação/controle, com o status HTTP correspondente. */
export class ErroControle extends Error {
  status: number;
  constructor(status: number, mensagem: string) {
    super(mensagem);
    this.status = status;
  }
}

export interface Mutacao {
  id: number;
  acao: string;
  codigo: string;
  detalhe?: Record<string, unknown>;
}

interface Desfazer extends Mutacao {
  /** Estado anterior da entrega. */
  antes: Registro;
}

export interface Filtros {
  busca?: string;
  status?: string;
  uf?: string;
  desdeMs?: number;
  ordenar: Ordenacao;
}

function normalizar(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const arredondar = (x: number, casas: number) => Math.round(x * 10 ** casas) / 10 ** casas;

export class Simulacao {
  readonly registros = new Map<string, Registro>();
  readonly #ativos = new Set<Registro>();
  readonly #ctx: ContextoGeracao;
  readonly #rngMutacoes: Rng;
  readonly #taxaMediaMs: number;
  readonly #desfazer = new Map<number, Desfazer>();
  #seq = 0;
  #idMutacao = 0;
  #proximaChegada: number;
  #ate: number;

  constructor(opcoes: OpcoesSimulacao, agoraMs: number) {
    this.#ate = agoraMs;
    this.#rngMutacoes = new Rng(opcoes.semente + 7919);
    this.#ctx = {
      rng: new Rng(opcoes.semente),
      proximaSeq: () => ++this.#seq,
      segundosUsados: new Set<number>(),
      intervaloMs: opcoes.intervaloOcorrenciaMs,
    };
    for (const a of opcoes.amostras) this.#adicionar(registroDeAmostra(this.#ctx, a, agoraMs));
    for (const r of gerarHistorico(this.#ctx, { total: opcoes.totalGeradas, agoraMs, dias: opcoes.dias })) {
      this.#adicionar(r);
    }
    this.#taxaMediaMs = opcoes.entregasPorHora > 0 ? 3_600_000 / opcoes.entregasPorHora : Infinity;
    this.#proximaChegada = this.#sortearChegada(agoraMs);
  }

  get agoraMs(): number {
    return this.#ate;
  }

  #adicionar(r: Registro): void {
    this.registros.set(r.codigo_rastreio, r);
    this.#sincronizarAtivo(r);
  }

  #sincronizarAtivo(r: Registro): void {
    if (r.proximaEm !== null) this.#ativos.add(r);
    else this.#ativos.delete(r);
  }

  #sortearChegada(aPartirDe: number): number {
    if (!Number.isFinite(this.#taxaMediaMs)) return Infinity;
    return aPartirDe + Math.max(1000, this.#ctx.rng.exponencial(this.#taxaMediaMs));
  }

  // -------------------------------------------------------------------------
  // O tempo passa
  // -------------------------------------------------------------------------

  /** Processa, em ordem cronológica, tudo o que acontece até `alvoMs`: ocorrências e entregas novas. */
  avancarAte(alvoMs: number): void {
    if (alvoMs <= this.#ate) return;
    for (;;) {
      let t = this.#proximaChegada;
      let quem: Registro | null = null;
      for (const r of this.#ativos) {
        if (r.proximaEm !== null && r.proximaEm < t) {
          t = r.proximaEm;
          quem = r;
        }
      }
      if (t > alvoMs) break;
      if (quem) {
        darPasso(this.#ctx, quem);
        this.#sincronizarAtivo(quem);
      } else {
        this.#adicionar(novaEntrega(this.#ctx, reservarSegundo(this.#ctx, t)));
        this.#proximaChegada = this.#sortearChegada(t);
      }
    }
    this.#ate = alvoMs;
  }

  /** Registra uma entrega nova agora, sem esperar o ritmo da simulação. */
  criarAgora(): Registro {
    const r = novaEntrega(this.#ctx, reservarSegundo(this.#ctx, this.#ate));
    this.#adicionar(r);
    return r;
  }

  // -------------------------------------------------------------------------
  // Consultas
  // -------------------------------------------------------------------------

  consultar(f: Filtros): Registro[] {
    const busca = f.busca ? normalizar(f.busca) : "";
    const uf = f.uf?.toUpperCase();
    let itens: Registro[] = [];
    for (const r of this.registros.values()) {
      if (f.status && r.status !== f.status) continue;
      if (uf && r.destinatario.uf !== uf) continue;
      if (f.desdeMs !== undefined && r.atualizadoMs < f.desdeMs) continue;
      if (
        busca &&
        !normalizar(`${r.codigo_rastreio}\n${r.nota_fiscal}\n${r.pedido_cliente}\n${r.destinatario.nome}`).includes(busca)
      ) {
        continue;
      }
      itens.push(r);
    }
    const comparar: Record<Ordenacao, (a: Registro, b: Registro) => number> = {
      "-criado_em": (a, b) => b.criadoMs - a.criadoMs || b.seq - a.seq,
      "-atualizado_em": (a, b) => b.atualizadoMs - a.atualizadoMs || b.seqAtualizacao - a.seqAtualizacao,
      atualizado_em: (a, b) => a.atualizadoMs - b.atualizadoMs || a.seqAtualizacao - b.seqAtualizacao,
    };
    itens = itens.sort(comparar[f.ordenar]);
    return itens;
  }

  obter(codigo: string): Registro | undefined {
    return this.registros.get(codigo);
  }

  /** Painel calculado a partir das entregas (mesmo formato de `PainelResumo`). */
  painel(): Record<string, unknown> {
    const hoje = formatarData(this.#ate);
    const por_status: Record<string, number> = {};
    const por_uf: Record<string, number> = {};
    const criadasPorDia = new Map<string, number>();
    const entreguesPorDia = new Map<string, number>();
    let emTransito = 0;
    let atrasadas = 0;
    let entregues = 0;
    let pontuais = 0;
    let somaDias = 0;
    const transito: readonly string[] = STATUS_EM_TRANSITO;
    const finais: readonly string[] = STATUS_FINAIS;
    for (const r of this.registros.values()) {
      por_status[r.status] = (por_status[r.status] ?? 0) + 1;
      const diaCriada = r.criado_em.slice(0, 10);
      criadasPorDia.set(diaCriada, (criadasPorDia.get(diaCriada) ?? 0) + 1);
      if (r.entregue_em) {
        const diaEntrega = r.entregue_em.slice(0, 10);
        entreguesPorDia.set(diaEntrega, (entreguesPorDia.get(diaEntrega) ?? 0) + 1);
        entregues++;
        if (diaEntrega <= r.previsao_entrega) pontuais++;
        somaDias += ((interpretarDataHora(r.entregue_em) ?? 0) - r.criadoMs) / DIA_MS;
      }
      if (transito.includes(r.status)) {
        emTransito++;
        por_uf[r.destinatario.uf] = (por_uf[r.destinatario.uf] ?? 0) + 1;
      }
      if (!finais.includes(r.status) && r.previsao_entrega < hoje) atrasadas++;
    }
    const por_dia = [];
    for (let i = 13; i >= 0; i--) {
      const dia = somarDias(hoje, -i);
      por_dia.push({ dia, criadas: criadasPorDia.get(dia) ?? 0, entregues: entreguesPorDia.get(dia) ?? 0 });
    }
    return {
      por_status,
      entregues_hoje: entreguesPorDia.get(hoje) ?? 0,
      por_dia,
      indicadores: {
        pontualidade: entregues > 0 ? arredondar(pontuais / entregues, 3) : 1,
        em_transito: emTransito,
        atrasadas,
        tempo_medio_dias: entregues > 0 ? arredondar(somaDias / entregues, 1) : 0,
      },
      por_uf: Object.fromEntries(Object.entries(por_uf).sort(([a], [b]) => a.localeCompare(b))),
    };
  }

  // -------------------------------------------------------------------------
  // Mudanças de dados injetáveis (cada uma pode ser desfeita)
  // -------------------------------------------------------------------------

  #escolher(codigo: string | undefined, preferirAtiva: boolean): Registro {
    if (codigo !== undefined) {
      const r = this.registros.get(codigo);
      if (!r) throw new ErroControle(404, `Entrega ${codigo} não existe na simulação.`);
      return r;
    }
    const base = preferirAtiva && this.#ativos.size > 0 ? [...this.#ativos] : [...this.registros.values()];
    if (base.length === 0) throw new ErroControle(409, "A simulação não tem entregas.");
    return this.#rngMutacoes.escolher(base);
  }

  #guardar(acao: string, r: Registro, detalhe?: Record<string, unknown>): Desfazer {
    const mutacao: Desfazer = {
      id: ++this.#idMutacao,
      acao,
      codigo: r.codigo_rastreio,
      antes: structuredClone(r),
      ...(detalhe ? { detalhe } : {}),
    };
    this.#desfazer.set(mutacao.id, mutacao);
    return mutacao;
  }

  #publica(m: Desfazer): Mutacao {
    const { antes: _antes, ...resto } = m;
    return resto;
  }

  /**
   * Status novo, fora da máquina de estados: uma ocorrência de um tipo novo leva a entrega a um
   * status que o coletor nunca viu. A entrega fica parada ali.
   */
  statusNovo(p: { codigo?: string; status?: string; tipo?: string; descricao?: string } = {}): Mutacao {
    const r = this.#escolher(p.codigo, true);
    const m = this.#guardar("status_novo", r);
    const status = p.status ?? "aguardando_retirada";
    aplicarOcorrencia(r, p.tipo ?? "disponivel_para_retirada", this.#ate, this.#ctx.proximaSeq(), {
      status,
      descricao: p.descricao ?? "Objeto disponível para retirada pelo destinatário",
    });
    r.plano = [];
    r.proximaEm = null;
    this.#sincronizarAtivo(r);
    m.detalhe = { status, tipo: r.ocorrencias[r.ocorrencias.length - 1]?.tipo };
    return this.#publica(m);
  }

  /** A entrega some do portal: sai da lista e o detalhe responde 404. */
  removerEntrega(p: { codigo?: string } = {}): Mutacao {
    const r = this.#escolher(p.codigo, false);
    const m = this.#guardar("remover_entrega", r);
    this.registros.delete(r.codigo_rastreio);
    this.#ativos.delete(r);
    return this.#publica(m);
  }

  /**
   * Ocorrência com data fora de ordem. `retroativoMs`: fica esse tempo ANTES da última ocorrência
   * existente (quebra a ordem cronológica). `futuroMs`: fica esse tempo DEPOIS de agora.
   * Em ambos, `atualizado_em` vira "agora" (a mudança é visível ao incremental) e deixa de ser
   * igual ao `ocorrido_em` da última ocorrência.
   */
  ocorrenciaComData(
    acao: "ocorrencia_retroativa" | "ocorrencia_futura",
    p: { codigo?: string; tipo?: string; retroativoMs?: number; futuroMs?: number } = {},
  ): Mutacao {
    const r = this.#escolher(p.codigo, true);
    const m = this.#guardar(acao, r);
    const ultima = r.ocorrencias[r.ocorrencias.length - 1];
    const ultimaMs = ultima ? (interpretarDataHora(ultima.ocorrido_em) ?? this.#ate) : this.#ate;
    const ocorridoMs =
      acao === "ocorrencia_retroativa" ? ultimaMs - (p.retroativoMs ?? 3_600_000) : this.#ate + (p.futuroMs ?? DIA_MS);
    let tipo = p.tipo;
    if (tipo === undefined) tipo = r.plano.shift() ?? "nova_tentativa";
    else if (r.plano[0] === tipo) r.plano.shift();
    aplicarOcorrencia(r, tipo, ocorridoMs, this.#ctx.proximaSeq(), { atualizadoMs: this.#ate });
    r.proximaEm =
      r.plano.length > 0 ? Math.max(r.proximaEm ?? 0, ocorridoMs + sortearIntervalo(this.#ctx), this.#ate) : null;
    this.#sincronizarAtivo(r);
    m.detalhe = { tipo, ocorrido_em: formatarDataHora(ocorridoMs) };
    return this.#publica(m);
  }

  /**
   * Muda um campo sem nova ocorrência e sem tocar `atualizado_em`: o incremental não enxerga.
   * `campo` aceita caminho com ponto (`destinatario.nome`). Sem `valor`, deriva um valor diferente.
   */
  mudancaSilenciosa(p: { codigo?: string; campo?: string; valor?: unknown } = {}): Mutacao {
    const campo = p.campo ?? "previsao_entrega";
    if (["codigo_rastreio", "ocorrencias", "plano", "proximaEm"].includes(campo.split(".")[0] as string)) {
      throw new ErroControle(400, `O campo ${campo} não pode ser alterado desta forma.`);
    }
    const r = this.#escolher(p.codigo, false);
    const caminho = campo.split(".");
    let alvo = r as unknown as Record<string, unknown>;
    for (const parte of caminho.slice(0, -1)) {
      const proximo = alvo[parte];
      if (!proximo || typeof proximo !== "object") throw new ErroControle(400, `Campo inexistente: ${campo}.`);
      alvo = proximo as Record<string, unknown>;
    }
    const chave = caminho[caminho.length - 1] as string;
    if (!(chave in alvo)) throw new ErroControle(400, `Campo inexistente: ${campo}.`);
    const m = this.#guardar("mudanca_silenciosa", r);
    const atual = alvo[chave];
    let novo = p.valor;
    if (novo === undefined) {
      if (typeof atual === "number") novo = arredondar(atual * 1.1 + 1, 2);
      else if (typeof atual === "string" && /^\d{4}-\d{2}-\d{2}$/.test(atual)) novo = somarDias(atual, 1);
      else novo = `${String(atual)} (alterado)`;
    }
    alvo[chave] = novo;
    ressincronizarCaches(r);
    m.detalhe = { campo, de: atual, para: novo };
    return this.#publica(m);
  }

  /** Desfaz uma mudança de dados (volta a entrega ao estado em que estava antes dela). */
  desfazer(id: number): Mutacao {
    const m = this.#desfazer.get(id);
    if (!m) throw new ErroControle(404, `Mudança ${id} não existe ou já foi desfeita.`);
    this.#desfazer.delete(id);
    const r = structuredClone(m.antes);
    this.registros.set(r.codigo_rastreio, r);
    for (const antigo of this.#ativos) if (antigo.codigo_rastreio === r.codigo_rastreio) this.#ativos.delete(antigo);
    this.#sincronizarAtivo(r);
    return this.#publica(m);
  }

  desfazerTodas(): Mutacao[] {
    return [...this.#desfazer.keys()].reverse().map((id) => this.desfazer(id));
  }

  mudancasAtivas(): Mutacao[] {
    return [...this.#desfazer.values()].map((m) => this.#publica(m));
  }
}
