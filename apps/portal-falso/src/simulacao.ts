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
  novasEntregas,
  registroDeAmostra,
  reservarSegundo,
  sortearIntervalo,
  sortearTamanhoDaChegada,
  type Amostra,
  type ContextoGeracao,
} from "./gerador.ts";
import { aplicarOcorrencia, DESCRICAO_POR_TIPO, localDaOcorrencia, ressincronizarCaches, type Registro } from "./modelo.ts";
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
  /**
   * `instavel`: grupos de entregas empatam em `criado_em` e `atualizado_em`, e a ordem de cada grupo
   * muda a cada consulta. Padrão `nenhum`.
   */
  empates?: "nenhum" | "instavel";
  /** Valor padrão de `atualizado_em` nas ocorrências retroativa e futura. Padrão `i4`. */
  mutacaoAtualizadoEm?: "i4" | "agora";
  /** Atraso padrão da mutação `atraso_visibilidade`, em ms. Padrão 30 s. */
  atrasoVisibilidadeMs?: number;
}

export type VarianteAtualizado = "i4" | "agora";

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

/** Uma ocorrência que já aconteceu mas ainda não aparece (mutação `atraso_visibilidade`). */
interface Pendente {
  /** Id da mutação que a criou. */
  id: number;
  codigo: string;
  tipo: string;
  ocorridoMs: number;
  visivelEm: number;
}

/** Ordem da última consulta e a base do embaralhamento dos empates. */
const SALTO_SEMENTE_EMPATES = 104_729;

/** Campos públicos que `mudancaSilenciosa` pode alterar: os que o portal plausivelmente corrige (hipótese). */
export const CAMPOS_CORRIGIVEIS: readonly string[] = [
  "valor_frete",
  "valor_mercadoria",
  "peso_kg",
  "volumes",
  "previsao_entrega",
  "nota_fiscal",
  "pedido_cliente",
  "destinatario",
  "origem",
];

/** Chaves de `por_status` no painel real (`amostras-api/painel_resumo.json`), na ordem em que ele as devolve. */
const STATUS_DO_PAINEL = [
  "em_transferencia",
  "cancelada",
  "entregue",
  "ocorrencia",
  "aguardando_coleta",
  "devolvida",
  "coletada",
  "em_rota_entrega",
] as const;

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
  readonly #pendentes: Pendente[] = [];
  readonly #semente: number;
  readonly #empatesInstaveis: boolean;
  readonly #variante: VarianteAtualizado;
  readonly #atrasoPadraoMs: number;
  /** Quantas consultas já embaralharam empates: o "contador por requisição" do embaralhamento. */
  #consultas = 0;
  #seq = 0;
  #idMutacao = 0;
  #proximaChegada: number;
  #ate: number;

  constructor(opcoes: OpcoesSimulacao, agoraMs: number) {
    this.#ate = agoraMs;
    this.#rngMutacoes = new Rng(opcoes.semente + 7919);
    this.#semente = opcoes.semente;
    this.#empatesInstaveis = opcoes.empates === "instavel";
    this.#variante = opcoes.mutacaoAtualizadoEm ?? "i4";
    this.#atrasoPadraoMs = opcoes.atrasoVisibilidadeMs ?? 30_000;
    this.#ctx = {
      rng: new Rng(opcoes.semente),
      proximaSeq: () => ++this.#seq,
      segundosUsados: new Set<number>(),
      intervaloMs: opcoes.intervaloOcorrenciaMs,
      empates: this.#empatesInstaveis,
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

  /**
   * Processa, em ordem cronológica, tudo o que acontece até `alvoMs`: ocorrências, entregas novas
   * (ou grupos de empate) e ocorrências que ficam visíveis depois de um atraso.
   */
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
      let pendente: Pendente | null = null;
      for (const p of this.#pendentes) {
        if (p.visivelEm < t) {
          t = p.visivelEm;
          quem = null;
          pendente = p;
        }
      }
      if (t > alvoMs) break;
      if (pendente) {
        this.#revelar(pendente);
      } else if (quem) {
        darPasso(this.#ctx, quem);
        this.#sincronizarAtivo(quem);
      } else {
        const tamanho = sortearTamanhoDaChegada(this.#ctx);
        for (const r of novasEntregas(this.#ctx, reservarSegundo(this.#ctx, t), tamanho)) this.#adicionar(r);
        this.#proximaChegada = this.#sortearChegada(t);
      }
    }
    this.#ate = alvoMs;
  }

  /** A ocorrência atrasada passa a aparecer: entra com o `ocorrido_em` (e `atualizado_em`) de quando aconteceu. */
  #revelar(p: Pendente): void {
    this.#pendentes.splice(this.#pendentes.indexOf(p), 1);
    const r = this.registros.get(p.codigo);
    if (!r) return;
    aplicarOcorrencia(r, p.tipo, p.ocorridoMs, this.#ctx.proximaSeq());
    this.#sincronizarAtivo(r);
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
    if (this.#empatesInstaveis) this.#embaralharEmpates(itens, f.ordenar === "-criado_em" ? (r) => r.criadoMs : (r) => r.atualizadoMs);
    return itens;
  }

  /**
   * Modo `empates: "instavel"`: dentro de cada grupo com a mesma chave de ordenação, a ordem é
   * sorteada de novo a cada consulta, de forma determinística (semente + contador de consultas).
   * É o que um banco sem desempate estável pode fazer entre uma página e a seguinte.
   */
  #embaralharEmpates(itens: Registro[], chave: (r: Registro) => number): void {
    const rng = new Rng((this.#semente + SALTO_SEMENTE_EMPATES + ++this.#consultas * 2_654_435_761) >>> 0);
    for (let i = 0; i < itens.length; ) {
      let j = i + 1;
      while (j < itens.length && chave(itens[j] as Registro) === chave(itens[i] as Registro)) j++;
      for (let k = j - 1; k > i; k--) {
        const sorteado = i + Math.floor(rng.proximo() * (k - i + 1));
        [itens[k], itens[sorteado]] = [itens[sorteado] as Registro, itens[k] as Registro];
      }
      i = j;
    }
  }

  obter(codigo: string): Registro | undefined {
    return this.registros.get(codigo);
  }

  /**
   * Painel calculado a partir das entregas (mesmo formato de `PainelResumo`). `vazio` = como se não
   * houvesse nenhuma entrega (conta encerrada ou não liberada com `efeitoConta.v2 = "vazio"`).
   */
  painel(vazio = false): Record<string, unknown> {
    const hoje = formatarData(this.#ate);
    // As 8 chaves conhecidas sempre aparecem, inclusive as que valem zero (como no painel real).
    const por_status: Record<string, number> = Object.fromEntries(STATUS_DO_PAINEL.map((st) => [st, 0]));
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
    for (const r of vazio ? [] : this.registros.values()) {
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
   * existente (quebra a ordem cronológica, I3). `futuroMs`: fica esse tempo DEPOIS de agora.
   *
   * `atualizado_em` depende da `variante` (padrão: a opção `mutacaoAtualizadoEm`):
   * - `i4`: igual ao `ocorrido_em` da nova última ocorrência, como em 62 de 62 entregas reais.
   *   A retroativa leva `atualizado_em` para ABAIXO do que já foi visto (o incremental, que lê
   *   `atualizado_desde = marca - margem`, só a vê se a margem cobrir o recuo); a futura leva
   *   `atualizado_em` para o FUTURO (o coletor deve limitar a marca pelo cabeçalho `Date`);
   * - `agora`: `atualizado_em` = agora, visível ao incremental, mas quebra a I4.
   */
  ocorrenciaComData(
    acao: "ocorrencia_retroativa" | "ocorrencia_futura",
    p: { codigo?: string; tipo?: string; retroativoMs?: number; futuroMs?: number; variante?: VarianteAtualizado } = {},
  ): Mutacao {
    const variante = p.variante ?? this.#variante;
    if (variante !== "i4" && variante !== "agora") throw new ErroControle(400, `Variante inválida: ${String(variante)}.`);
    const r = this.#escolher(p.codigo, true);
    const m = this.#guardar(acao, r);
    const ultima = r.ocorrencias[r.ocorrencias.length - 1];
    const ultimaMs = ultima ? (interpretarDataHora(ultima.ocorrido_em) ?? this.#ate) : this.#ate;
    const ocorridoMs =
      acao === "ocorrencia_retroativa" ? ultimaMs - (p.retroativoMs ?? 3_600_000) : this.#ate + (p.futuroMs ?? DIA_MS);
    let tipo = p.tipo;
    if (tipo === undefined) tipo = r.plano.shift() ?? "nova_tentativa";
    else if (r.plano[0] === tipo) r.plano.shift();
    aplicarOcorrencia(r, tipo, ocorridoMs, this.#ctx.proximaSeq(), variante === "agora" ? { atualizadoMs: this.#ate } : {});
    r.proximaEm =
      r.plano.length > 0 ? Math.max(r.proximaEm ?? 0, ocorridoMs + sortearIntervalo(this.#ctx), this.#ate) : null;
    this.#sincronizarAtivo(r);
    m.detalhe = { tipo, ocorrido_em: formatarDataHora(ocorridoMs), atualizado_em: r.atualizado_em, variante };
    return this.#publica(m);
  }

  /**
   * Ocorrência inserida NO MEIO do histórico (entre duas existentes, por padrão entre a penúltima e a
   * última), com `ocorrido_em` entre as duas. A última ocorrência, o status e `atualizado_em` não
   * mudam: pela I4 a lista fica igual, então nem o incremental nem o hash da lista a veem. Só a
   * releitura do detalhe (reconciliação) pega. Quebra a I8 ("o histórico só cresce no fim").
   * `apos`: índice da ocorrência depois da qual inserir (0 = logo depois do registro).
   */
  ocorrenciaNoMeio(p: { codigo?: string; tipo?: string; apos?: number } = {}): Mutacao {
    let r: Registro;
    if (p.codigo !== undefined) r = this.#escolher(p.codigo, false);
    else {
      const comDuas = [...this.registros.values()].filter((x) => x.ocorrencias.length >= 2);
      const ativas = comDuas.filter((x) => this.#ativos.has(x));
      const base = ativas.length > 0 ? ativas : comDuas;
      if (base.length === 0) throw new ErroControle(409, "Nenhuma entrega com duas ocorrências ou mais.");
      r = this.#rngMutacoes.escolher(base);
    }
    const n = r.ocorrencias.length;
    if (n < 2) throw new ErroControle(409, `A entrega ${r.codigo_rastreio} tem menos de duas ocorrências.`);
    const apos = p.apos ?? n - 2;
    if (!Number.isInteger(apos) || apos < 0 || apos > n - 2) {
      throw new ErroControle(400, `apos precisa ser um inteiro entre 0 e ${n - 2}.`);
    }
    const m = this.#guardar("ocorrencia_no_meio", r);
    const antesMs = interpretarDataHora((r.ocorrencias[apos] as { ocorrido_em: string }).ocorrido_em) ?? this.#ate;
    const depoisMs = interpretarDataHora((r.ocorrencias[apos + 1] as { ocorrido_em: string }).ocorrido_em) ?? antesMs;
    const ocorridoMs = antesMs + Math.floor((depoisMs - antesMs) / 2000) * 1000;
    const tipo = p.tipo ?? "atraso_transferencia";
    r.ocorrencias.splice(apos + 1, 0, {
      tipo,
      descricao: DESCRICAO_POR_TIPO[tipo] ?? `Ocorrência ${tipo}`,
      local: localDaOcorrencia(tipo, r),
      ocorrido_em: formatarDataHora(ocorridoMs),
    });
    m.detalhe = { tipo, posicao: apos + 1, ocorrido_em: formatarDataHora(ocorridoMs) };
    return this.#publica(m);
  }

  /**
   * Atraso de visibilidade: a ocorrência acontece agora (`ocorrido_em` = agora, e `atualizado_em`
   * igual, pela I4), mas a entrega só a mostra, na lista, no detalhe e no painel, `atrasoMs` depois
   * (padrão: a opção `atrasoVisibilidadeMs`, 30 s). Quando aparece, `atualizado_em` já ficou para
   * trás: um coletor que avançou a marca do incremental nesse meio-tempo a perde, a menos que a
   * margem de sobreposição cubra o atraso. É o `buscado_em - atualizado_em` do plano.
   * Precisa de tempo dos dados andando (`controle.avancar` no modo manual) para a ocorrência aparecer.
   */
  atrasoVisibilidade(p: { codigo?: string; tipo?: string; atrasoMs?: number } = {}): Mutacao {
    const atrasoMs = p.atrasoMs ?? this.#atrasoPadraoMs;
    if (!Number.isFinite(atrasoMs) || atrasoMs < 0) throw new ErroControle(400, "atrasoMs precisa ser um número >= 0.");
    const r = this.#escolher(p.codigo, true);
    const m = this.#guardar("atraso_visibilidade", r);
    const ocorridoMs = Math.floor(this.#ate / 1000) * 1000;
    let tipo = p.tipo;
    if (tipo === undefined) tipo = r.plano.shift() ?? "nova_tentativa";
    else if (r.plano[0] === tipo) r.plano.shift();
    const visivelEm = ocorridoMs + atrasoMs;
    // A entrega não anda sozinha enquanto a ocorrência não aparece.
    if (r.plano.length > 0) r.proximaEm = Math.max(r.proximaEm ?? 0, visivelEm + sortearIntervalo(this.#ctx));
    this.#pendentes.push({ id: m.id, codigo: r.codigo_rastreio, tipo, ocorridoMs, visivelEm });
    m.detalhe = { tipo, ocorrido_em: formatarDataHora(ocorridoMs), visivel_em: formatarDataHora(visivelEm), atrasoMs };
    if (atrasoMs === 0) this.#revelar(this.#pendentes[this.#pendentes.length - 1] as Pendente);
    return this.#publica(m);
  }

  /**
   * Muda um campo sem nova ocorrência e sem tocar `atualizado_em`: o incremental não enxerga.
   * `campo` aceita caminho com ponto (`destinatario.nome`). Sem `valor`, deriva um valor diferente.
   *
   * Só vale para campos públicos que o portal plausivelmente corrige (`CAMPOS_CORRIGIVEIS`).
   * Nunca `criado_em` (o princípio de paginação depende de ele ser imutável), `codigo_rastreio`
   * (a chave), `atualizado_em`, `status`, `entregue_em` nem o histórico: o status e as datas só
   * mudam por ocorrências.
   */
  mudancaSilenciosa(p: { codigo?: string; campo?: string; valor?: unknown } = {}): Mutacao {
    const campo = p.campo ?? "previsao_entrega";
    if (!CAMPOS_CORRIGIVEIS.includes(campo.split(".")[0] as string)) {
      throw new ErroControle(
        400,
        `O campo ${campo} não pode ser alterado desta forma (permitidos: ${CAMPOS_CORRIGIVEIS.join(", ")}).`,
      );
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

  /**
   * Desfaz uma mudança de dados: a entrega volta ao estado em que estava antes dela, **mas com
   * `atualizado_em` igual ao horário do desfazer** (e não o antigo). O motivo: restaurar o
   * `atualizado_em` antigo faria o dado mudar sem avançar a marca do incremental, uma regressão
   * silenciosa que o coletor nunca veria. Efeito colateral: a I4 deixa de valer para a entrega
   * restaurada (`atualizado_em` passa a ser maior que o `ocorrido_em` da última ocorrência).
   * Se a entrega estava em andamento, o próximo passo nunca fica no passado.
   */
  desfazer(id: number): Mutacao {
    const m = this.#desfazer.get(id);
    if (!m) throw new ErroControle(404, `Mudança ${id} não existe ou já foi desfeita.`);
    this.#desfazer.delete(id);
    for (let i = this.#pendentes.length - 1; i >= 0; i--) if (this.#pendentes[i]?.id === id) this.#pendentes.splice(i, 1);
    const r = structuredClone(m.antes);
    r.atualizado_em = formatarDataHora(this.#ate);
    r.atualizadoMs = Math.floor(this.#ate / 1000) * 1000;
    r.seqAtualizacao = this.#ctx.proximaSeq();
    if (r.proximaEm !== null) r.proximaEm = Math.max(r.proximaEm, this.#ate);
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
