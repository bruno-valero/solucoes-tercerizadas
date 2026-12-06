/**
 * Motor da sincronização (entrega 6b): fase A (carga inicial), fase B (fila de detalhes) e o
 * incremental, escalonados por `passo()`, que faz UMA unidade de trabalho por vez.
 *
 * Escalonador: um único laço, concorrência 1 (todas as requisições passam pelo cliente HTTP e pelo
 * limitador da 6a). Por ser SERIAL, as respostas são aplicadas na ordem em que chegam; é isso que
 * permite comparar `atualizado_em` com o guardado sem corrida entre duas leituras da mesma entrega.
 * Prioridades, da mais urgente:
 *   1. detalhe pedido pela interface (fila, prioridade 0);
 *   2. ciclo do incremental, quando vence (também durante a fase A, depois da primeira página);
 *   3. detalhes de mudanças vistas pelo incremental (fila, prioridade 1);
 *   4. próxima página da fase A;
 *   5. demais detalhes (fila, prioridades 2–4: não finais, finais, reconciliação);
 *   6. reconciliação (etapa 9): próxima página da varredura ou passo seguinte dela.
 * A fase A vem antes dos detalhes 2–4, para a lista ficar disponível enquanto a fila de históricos roda.
 *
 * Reconciliação (docs/plans/09-reconciliacao.md): a cada `reconciliacaoMs` desde o fim da anterior
 * (ou quando a interface pede), depois da carga inicial e com a fila 2–3 vazia, uma varredura lê a
 * lista inteira por `-criado_em` com estado próprio (`varredura_*`; nunca mexe em `marca_incremental`):
 *   lendo       página a página; hash diferente com histórico pendente → detalhe (prioridade 4, sem
 *               reabrir `esgotada`); página que falha é retomada no mesmo offset (também após reinício);
 *               completa = todas as páginas + autoverificação (até 3 passadas complementares);
 *   candidatas  relê o detalhe das não finais; não vistas desde o início (`visto_em`, relógio do banco)
 *               → detalhe; 404 `nao_encontrado` marca ausente (trava: total 0 ou > 5% da base);
 *   painel      logo depois de um ciclo do incremental: `/painel/resumo` × contagem local (I10).
 * Descartada se passar de 30 min sem concluir.
 *
 * Princípio de paginação (docs/modelo/paginacao.md): offset em ordem DECRESCENTE de um campo que só
 * cresce. Fase A por `-criado_em` (nada existente é pulado; remoção acima do cursor e empates
 * instáveis são pegos pela autoverificação); incremental por `-atualizado_em` desde `marca − margem`.
 */
import type { Conexao } from "@rotacerta/banco";
import { ListaEntregasBruta } from "@rotacerta/contratos";
import { ErroConta, ErroEncerrando, ErroLockPerdido, ErroLoginBloqueado, ErroPortal } from "./erros.ts";
import { registrarAlerta, type Sql } from "./estado.ts";
import { enfileirar, Fila, type ItemFila, type OpcoesFila, type PedidoDetalhe } from "./fila.ts";
import type { Log } from "./log.ts";
import type { VigiaPortal } from "./mudanca.ts";
import type { Portal } from "./portal.ts";
import { compararContagens, descreverDivergencia, mesmaDivergencia, type Divergencia } from "./contagem.ts";
import { gravarDaLista, gravarDetalhe, marcarAusenteSeCandidata, type ResultadoLista } from "./repositorio.ts";
import { proximoIntervalo, RITMO_PADRAO, type ConfigRitmo, type ModoRitmo } from "./politica-incremental.ts";
import { duracao } from "./tempo.ts";

export interface OpcoesSincronizador {
  /**
   * Faixa fixa [mín, máx] ms para o intervalo do incremental (testes). Sem ela, vale a política
   * `proximoIntervalo` (politica-incremental.ts) com `ritmo` e `modo`. A faixa fixa ignora o mínimo
   * de 10 s: só para testes.
   */
  incrementalMs?: [number, number];
  modo?: ModoRitmo;
  /** Configuração do ritmo adaptativo (padrão: plano; por ambiente em `config.ts`). */
  ritmo?: ConfigRitmo;
  /** Sobreposição do incremental. Padrão 5 min. */
  margemMs?: number;
  /** Prefixo das rotas de dados (`PORTAL_PREFIXO_DADOS`). Padrão `/v2`. */
  prefixoDados?: string;
  /** `por_pagina` pedido (o portal recorta em silêncio; vale o devolvido). Padrão 50. */
  porPagina?: number;
  /** Intervalo mínimo entre linhas de progresso. Padrão 10 s. */
  progressoMs?: number;
  /** Espera máxima quando não há trabalho. Padrão 2 s. */
  ociosoMaxMs?: number;
  /** Passadas complementares da fase A enquanto faltar entrega (empates instáveis, remoções). Padrão 3. */
  maxComplementares?: number;
  fila?: OpcoesFila;
  /** Intervalo entre varreduras de reconciliação, do fim de uma ao início da outra. `null` desliga. Padrão 15 min. */
  reconciliacaoMs?: number | null;
  /** Varredura que passa disto sem concluir é descartada. Padrão 30 min. */
  reconciliacaoMaxMs?: number;
  /** Primeira espera de um detalhe que volta pendente (dobra a cada vez até esgotar). Padrão 5 s. */
  pendenteMs?: number;
  /** Detector de mudança técnica: sinal de contrato e "normal" das rotas de dados. */
  vigia?: VigiaPortal;
  antesDeGravar?: () => Promise<void>;
}

interface EstadoCarga {
  concluida: boolean;
  offset: number;
  totalInicial: number | null;
  iniciadaEm: Date | null;
  complementar: boolean;
  varreduraId: number;
  marca: number | null;
}

type EtapaVarredura = "lendo" | "candidatas" | "painel";

/** Estado da varredura de reconciliação: colunas `varredura_*` de `estado_coletor` + contadores do log. */
interface EstadoVarredura {
  etapa: EtapaVarredura | null;
  id: number;
  offset: number;
  totalInicial: number | null;
  passadas: number;
  /** Início da última varredura (relógio do banco); mantido depois que ela termina. */
  iniciadaEm: Date | null;
  // Só em memória (um reinício no meio zera; o resumo usa o que se sabe):
  divergencias: number;
  candidatas: number;
  naoFinais: number;
  completa: boolean;
  viuTotalZero: boolean;
}

function novaVarredura(): EstadoVarredura {
  return {
    etapa: null, id: 0, offset: 0, totalInicial: null, passadas: 0, iniciadaEm: null,
    divergencias: 0, candidatas: 0, naoFinais: 0, completa: false, viuTotalZero: false,
  };
}

/** Fração da base acima da qual as candidatas a ausente são suspeitas (nenhuma é marcada). */
const TRAVA_AUSENCIA = 0.05;

/** Erros do portal inteiro (não do item): adiam o item sem contar tentativa e sobem para o laço. */
const FALHAS_DO_PORTAL = new Set(["manutencao", "rede", "timeout", "limite", "sessao", "mudanca", "http_5xx"]);

/**
 * Falha do portal que pode ser do ITEM e não do portal inteiro: só o 5xx, a aplicação respondendo
 * erro para aquele código. Timeout e rede ficam de fora de propósito: lentidão do portal pode pegar
 * só os históricos grandes, e isso é culpa do portal, não da entrega (segunda rodada de 06/12).
 * Só conta quando OUTROS detalhes responderam entre uma falha e a seguinte.
 */
const FALHAS_QUE_PODEM_SER_DO_ITEM = new Set(["http_5xx"]);
/** Falhas seguidas de um item, com outros detalhes respondendo, até virar falha do item. */
const FALHAS_ISOLADAS_DO_ITEM = 3;

/**
 * Itens esgotados voltam uma vez por varredura, com uma tentativa só, se a última espera venceu há
 * mais de 15 min (no máximo 20 por varredura: custo limitado mesmo com entregas que falham sempre).
 * Sem isto, uma entrega final esgotada ficaria com o histórico incompleto até alguém abri-la.
 */
const REABRIR_ESGOTADAS_APOS_MS = 15 * 60_000;
const REABRIR_ESGOTADAS_LIMITE = 20;

const fmt = (n: number) => n.toLocaleString("pt-BR");

/**
 * Erro do Postgres por causa do DADO (classes 22 e 23: valor inválido, como um caractere nulo num
 * texto, ou restrição violada). Repetir não adianta: é falha do item, não do banco. Os demais erros
 * de banco (conexão, lock) sobem e o laço repete.
 */
function erroDeDado(e: unknown): { codigo: string; mensagem: string } | null {
  const codigo = (e as { code?: unknown })?.code;
  if (typeof codigo !== "string" || !/^(22|23)/.test(codigo)) return null;
  return { codigo, mensagem: (e as Error).message };
}

function pedidoRegressao(res: ResultadoLista): PedidoDetalhe {
  return { codigo: res.codigo, prioridade: 1, motivo: "regressao", regressaoEm: res.atualizadoMs ?? undefined };
}

export class Sincronizador {
  readonly #sql: Conexao;
  readonly #portal: Portal;
  readonly #log: Log;
  readonly #fila: Fila;
  readonly #o: Required<Omit<OpcoesSincronizador, "fila" | "modo" | "ritmo" | "incrementalMs" | "vigia" | "antesDeGravar" | "reconciliacaoMs">>;
  readonly #reconciliacaoMs: number | null;
  readonly #antesDeGravar: (() => Promise<void>) | undefined;
  readonly #vigia: VigiaPortal | undefined;
  readonly #modo: ModoRitmo;
  readonly #ritmo: ConfigRitmo;
  readonly #faixaFixa: [number, number] | null;
  /** Fim da última tentativa de ciclo e o sorteio do jitter para o próximo. */
  #ultimoCicloEm = 0;
  #sorteio = Math.random();
  /** `atividade_interface.ativa_em`, relido no máximo a cada 2 s. */
  #interfaceAtivaEm: number | null = null;
  #interfaceLidaEm = 0;
  /** Quando o incremental viu a última mudança (entrada da política de ritmo). */
  #ultimaMudancaEm: number | null = null;
  readonly #aoConcluirCarga: () => void;
  #c: EstadoCarga = { concluida: false, offset: 0, totalInicial: null, iniciadaEm: null, complementar: false, varreduraId: 0, marca: null };
  #porPagina: number;
  // Progresso (só para o log).
  #inicioCargaMs = 0;
  #paginasLidas = 0;
  #inicioDetalhesMs = 0;
  #detalhesFeitos = 0;
  /** Só em memória: falhas seguidas do portal por item e quantos detalhes responderam até a última. */
  readonly #falhasDoItem = new Map<string, { n: number; respostas: number }>();
  /** Respostas da aplicação na rota de detalhe (200 ou 404): prova de que a ROTA DE DETALHE está de pé. */
  #detalhesRespondidos = 0;
  /** Só em memória: quando cada código antecipou uma varredura pela última vez (404 fora de varredura). */
  readonly #antecipadas = new Map<string, number>();
  #ultimoProgressoMs = 0;
  #filaTinhaItens = false;
  #avisouFuturo = false;
  #complementares = 0;
  #vaziaAvisada = 0;
  #v: EstadoVarredura = novaVarredura();

  constructor(sql: Conexao, portal: Portal, log: Log, aoConcluirCarga: () => void, opcoes: OpcoesSincronizador = {}) {
    this.#sql = sql;
    this.#portal = portal;
    this.#log = log;
    this.#aoConcluirCarga = aoConcluirCarga;
    this.#fila = new Fila(sql, opcoes.fila);
    this.#modo = opcoes.modo ?? "demo";
    this.#ritmo = opcoes.ritmo ?? RITMO_PADRAO;
    this.#faixaFixa = opcoes.incrementalMs ?? null;
    this.#vigia = opcoes.vigia;
    this.#antesDeGravar = opcoes.antesDeGravar;
    this.#o = {
      margemMs: opcoes.margemMs ?? 300_000,
      prefixoDados: opcoes.prefixoDados ?? "/v2",
      porPagina: opcoes.porPagina ?? 50,
      progressoMs: opcoes.progressoMs ?? 10_000,
      ociosoMaxMs: opcoes.ociosoMaxMs ?? 2_000,
      maxComplementares: opcoes.maxComplementares ?? 3,
      reconciliacaoMaxMs: opcoes.reconciliacaoMaxMs ?? 1_800_000,
      pendenteMs: opcoes.pendenteMs ?? 5_000,
    };
    this.#reconciliacaoMs = opcoes.reconciliacaoMs === undefined ? 900_000 : opcoes.reconciliacaoMs;
    this.#porPagina = this.#o.porPagina;
  }

  get emCarga(): boolean {
    return !this.#c.concluida;
  }

  get fila(): Fila {
    return this.#fila;
  }

  /** Lê o estado da carga e do incremental (retomada depois de um reinício). */
  async carregar(): Promise<void> {
    const [l] = await this.#sql<
      {
        fase_a_concluida: boolean;
        fase_a_offset: number;
        fase_a_total_inicial: number | null;
        fase_a_iniciada_em: Date | null;
        fase_a_complementar: boolean;
        fase_a_passadas_complementares: number;
        varredura_id: number;
        marca_incremental: Date | null;
        varredura_etapa: EtapaVarredura | null;
        varredura_offset: number | null;
        varredura_total_inicial: number | null;
        varredura_passadas_complementares: number;
        varredura_iniciada_em: Date | null;
        varredura_completa: boolean | null;
      }[]
    >`select fase_a_concluida, fase_a_offset, fase_a_total_inicial, fase_a_iniciada_em, fase_a_complementar, fase_a_passadas_complementares,
        varredura_id, marca_incremental, varredura_etapa, varredura_offset, varredura_total_inicial,
        varredura_passadas_complementares, varredura_iniciada_em, varredura_completa
      from estado_coletor where id = 1`;
    if (!l) return;
    this.#v = {
      ...novaVarredura(),
      etapa: l.fase_a_concluida ? l.varredura_etapa : null,
      id: l.varredura_id,
      offset: l.varredura_offset ?? 0,
      totalInicial: l.varredura_total_inicial,
      passadas: l.varredura_passadas_complementares,
      iniciadaEm: l.varredura_iniciada_em,
      completa: l.varredura_completa === true,
    };
    this.#complementares = l.fase_a_passadas_complementares;
    this.#c = {
      concluida: l.fase_a_concluida,
      offset: l.fase_a_offset,
      totalInicial: l.fase_a_total_inicial,
      iniciadaEm: l.fase_a_iniciada_em,
      complementar: l.fase_a_complementar,
      varreduraId: l.varredura_id,
      marca: l.marca_incremental?.getTime() ?? null,
    };
    if (l.fase_a_concluida) this.#log("carga", "carga inicial já concluída: seguindo com o incremental e a fila");
    else if (l.fase_a_iniciada_em) this.#log("carga", `retomando a carga inicial no offset ${fmt(l.fase_a_offset)} (varredura ${l.varredura_id})`);
    await this.#limparAlertasDeOrdem();
    if (this.#v.etapa) {
      this.#log("reconciliacao", `retomando a varredura ${this.#v.id} (etapa ${this.#v.etapa}${this.#v.etapa === "lendo" ? `, offset ${fmt(this.#v.offset)}` : ""})`);
    }
  }

  /**
   * Regra de ordem do histórico (decisão do candidato): a ordem é nossa, não alerta. Resolve os alertas
   * `historico_ordem` (não existem mais) e os `historico_reescrito` abertos pela regra antiga (sem
   * `criterio: "evento_sumiu"`): eles não podem ser reavaliados sem o histórico de então, e a regra
   * antiga alertava reordenação e inserção no meio (os 33 do banco real eram da inversão).
   */
  async #limparAlertasDeOrdem(): Promise<void> {
    const r = await this.#sql<{ tipo: string; n: number }[]>`
      with resolvidos as (
        update alertas set resolvido_em = now()
        where resolvido_em is null and (tipo = 'historico_ordem'
          or (tipo = 'historico_reescrito' and coalesce(detalhes ->> 'criterio', '') <> 'evento_sumiu'))
        returning tipo)
      select tipo, count(*) as n from resolvidos group by tipo`;
    for (const { tipo, n } of r) {
      this.#log("gravacao", `${n} alerta(s) ${tipo} da regra antiga resolvido(s): a ordem do histórico é nossa; reescrita = evento que sumiu`);
    }
  }

  /** Uma unidade de trabalho. Devolve quantos ms esperar antes do próximo passo (0 = há mais). */
  async passo(): Promise<number> {
    let item = await this.#fila.proximo(0, 0);
    if (item) return this.#detalhe(item);
    if (this.#c.marca !== null && Date.now() >= (await this.#proximoIncremental())) {
      try {
        await this.#incremental();
      } finally {
        // Um ciclo lento deixa tempo para avançar a fase A ou consumir a fila.
        this.#ultimoCicloEm = Date.now();
        this.#sorteio = Math.random();
      }
      // I10: o painel é lido logo depois de um ciclo, para a contagem local estar o mais fresca possível.
      if (this.#v.etapa === "painel") await this.#conferirPainel();
      return 0;
    }
    item = await this.#fila.proximo(1, 1);
    if (item) return this.#detalhe(item);
    if (!this.#c.concluida) {
      await this.#paginaFaseA();
      return 0;
    }
    item = await this.#fila.proximo(2, 4);
    if (item) return this.#detalhe(item);
    if (await this.#reconciliacao()) return 0;

    // Ocioso: avisa uma vez que a fila esvaziou e espera o que vencer primeiro.
    const { pendentes, esgotadas } = await this.#fila.contar();
    // Só depois de um lote relevante (a carga, ou 20+ detalhes desde o último aviso): mudanças
    // avulsas do incremental não poluem o log da demo.
    if (pendentes === 0 && this.#filaTinhaItens && (this.#vaziaAvisada === 0 || this.#detalhesFeitos - this.#vaziaAvisada >= 20)) {
      this.#filaTinhaItens = false;
      this.#vaziaAvisada = this.#detalhesFeitos;
      const decorrido = this.#inicioDetalhesMs ? ` em ${duracao(Date.now() - this.#inicioDetalhesMs)}` : "";
      this.#log("detalhes", `fila vazia: históricos em dia (${fmt(this.#detalhesFeitos)} buscados${decorrido}${esgotadas ? `; ${esgotadas} esgotados` : ""})`);
    }
    const ateFila = (await this.#fila.proximoEmMs()) ?? Infinity;
    const ateIncremental = this.#c.marca === null ? Infinity : (await this.#proximoIncremental()) - Date.now();
    return Math.max(0, Math.min(ateFila, ateIncremental, this.#o.ociosoMaxMs));
  }

  // -------------------------------------------------------------------------------------------
  // Fase A
  // -------------------------------------------------------------------------------------------

  async #paginaFaseA(): Promise<void> {
    if (this.#c.iniciadaEm === null && this.#c.offset === 0 && this.#paginasLidas === 0) {
      const [l] = await this.#sql<{ varredura_id: number }[]>`
        update estado_coletor set varredura_id = varredura_id + 1, fase_a_offset = 0, fase_a_complementar = false,
          fase_a_passadas_complementares = 0,
          varredura_teve_erro = false, varredura_iniciada_em = now(), atualizado_em = now()
        where id = 1 returning varredura_id`;
      this.#c.varreduraId = l!.varredura_id;
      this.#log("carga", `carga inicial começando (varredura ${this.#c.varreduraId}): lista por -criado_em, ${this.#o.porPagina} por página`);
    }
    if (this.#inicioCargaMs === 0) this.#inicioCargaMs = Date.now();
    const { r, env, pagina, resultados, novoOffset } = await this.#lerPaginaCriadoEm(this.#c.offset, this.#c.varreduraId, (res) =>
      res.regressao
        ? pedidoRegressao(res)
        : res.pendente
          ? { codigo: res.codigo, prioridade: res.final ? 3 : 2, ordem: -(res.criadoMs ?? 0) / 1000, motivo: "carga" }
          : null,
    );
    const itens = env.itens;
    const totalInicial = this.#c.offset === 0 ? env.total : this.#c.totalInicial ?? env.total;
    const iniciadaEm = this.#c.iniciadaEm ?? new Date(r.dataPortalMs ?? r.recebidaEmMs);
    const marca = this.#c.marca ?? iniciadaEm.getTime();
    await this.#sql`
      update estado_coletor set fase_a_offset = ${novoOffset}, fase_a_total_inicial = ${totalInicial},
        fase_a_iniciada_em = ${iniciadaEm}, marca_incremental = ${new Date(marca)},
        atualizado_em = now()
      where id = 1`;
    if (this.#c.iniciadaEm === null) this.#ultimoCicloEm = Date.now();
    Object.assign(this.#c, { offset: novoOffset, totalInicial, iniciadaEm, marca });
    this.#paginasLidas++;
    if (resultados.some((x) => x !== null)) this.#filaTinhaItens = true;

    const fim = itens.length === 0 || this.#c.offset >= env.total;
    const agora = Date.now();
    if (fim || agora - this.#ultimoProgressoMs >= this.#o.progressoMs || this.#paginasLidas === 1) {
      this.#ultimoProgressoMs = agora;
      const porPagMs = (agora - this.#inicioCargaMs) / this.#paginasLidas;
      const restantes = Math.max(0, env.total_paginas - pagina);
      const { pendentes } = await this.#fila.contar();
      this.#log(
        "carga",
        `página ${pagina}/${env.total_paginas}: ${fmt(Math.min(this.#c.offset, env.total))} de ${fmt(env.total)} entregas` +
          `${this.#c.complementar ? " (passada complementar)" : ""}; históricos na fila: ${fmt(pendentes)}` +
          (restantes > 0 ? `; ~${duracao(restantes * porPagMs)} para terminar a lista` : ""),
      );
    }
    if (fim) await this.#autoverificar(env.total);
  }

  /**
   * Autoverificação (critério explícito de "carga completa"): códigos distintos vistos nesta
   * varredura ≥ `total` do início da passada. Faltando (remoção acima do cursor, empate instável),
   * até três passadas complementares com a mesma varredura (a contagem é a união). Se ainda faltar, conclui
   * com alerta: a reconciliação (etapa 9) completa.
   */
  async #autoverificar(totalFinal: number): Promise<void> {
    const [l] = await this.#sql<{ n: number }[]>`select count(*) as n from entregas where visto_varredura = ${this.#c.varreduraId}`;
    const vistos = l!.n;
    const esperado = this.#c.totalInicial ?? totalFinal;
    if (vistos >= esperado) {
      this.#log("carga", `autoverificação ok: ${fmt(vistos)} entregas distintas vistas ≥ total ${fmt(esperado)} (lista completa em ${duracao(Date.now() - this.#inicioCargaMs)})`);
      return this.#concluirCarga();
    }
    if (this.#complementares < this.#o.maxComplementares) {
      const passadas = this.#complementares + 1;
      await this.#sql`
        update estado_coletor set fase_a_complementar = true, fase_a_offset = 0, fase_a_total_inicial = null,
          fase_a_passadas_complementares = ${passadas}, atualizado_em = now() where id = 1`;
      this.#complementares = passadas;
      this.#log("carga", `autoverificação: ${fmt(vistos)} de ${fmt(esperado)} vistas; faltam ${esperado - vistos}: passada complementar ${passadas}/${this.#o.maxComplementares}`);
      this.#c.complementar = true;
      this.#c.offset = 0;
      this.#c.totalInicial = null;
      return;
    }
    this.#log("carga", `autoverificação: ainda faltam ${esperado - vistos} depois de ${this.#complementares} passada(s) complementar(es); a reconciliação completa (alerta aberto)`);
    await registrarAlerta(this.#sql, "carga_incompleta", "carga_incompleta", { vistos, esperado, varredura: this.#c.varreduraId });
    await this.#concluirCarga();
  }

  async #concluirCarga(): Promise<void> {
    await this.#sql`
      update estado_coletor set fase_a_concluida = true, varredura_offset = null, modo = 'operando', motivo_modo = null,
        atualizado_em = now()
      where id = 1`;
    this.#c.concluida = true;
    this.#aoConcluirCarga();
  }

  /**
   * Lê e grava UMA página da lista por `-criado_em` a partir de `offset`, com `visto_varredura =
   * varreduraId` (fase A e varredura de reconciliação). Não mexe em estado nenhum: quem chama grava o
   * próprio offset. Se o `por_pagina` mudou e o offset ficou no meio de uma página, os já lidos são
   * relidos (o upsert é idempotente).
   */
  async #lerPaginaCriadoEm(
    offset: number,
    varreduraId: number,
    pedido: (r: ResultadoLista) => PedidoDetalhe | null,
    opcoesFila?: { reabrirEsgotada?: boolean },
  ) {
    const pagina = Math.floor(offset / this.#porPagina) + 1;
    const r = await this.#portal.obterResposta("lista", `${this.#o.prefixoDados}/entregas?ordenar=-criado_em&por_pagina=${this.#o.porPagina}&pagina=${pagina}`);
    await this.#antesDeGravar?.();
    const env = await this.#portal.validar("lista", r.corpo, ListaEntregasBruta);
    this.#porPagina = env.por_pagina;
    const inicioPagina = (pagina - 1) * env.por_pagina;
    const resultados = await this.#gravarPagina(env.itens, varreduraId, pedido, opcoesFila);
    const novoOffset = Math.max(offset, inicioPagina + env.itens.length);
    return { r, env, pagina, resultados, novoOffset, fim: env.itens.length === 0 || novoOffset >= env.total };
  }

  /**
   * Grava os itens de uma página numa transação (uma savepoint por item) e enfileira os detalhes.
   * `reabrirEsgotada: false` vale para os pedidos de prioridade 2–4 (os urgentes sempre reabrem).
   */
  async #gravarPagina(
    itens: unknown[],
    varreduraId: number | null,
    pedido: (r: ResultadoLista) => PedidoDetalhe | null,
    { reabrirEsgotada = true }: { reabrirEsgotada?: boolean } = {},
  ): Promise<(ResultadoLista | null)[]> {
    const resultados: (ResultadoLista | null)[] = [];
    await this.#sql.begin(async (tx) => {
      const pedidos: PedidoDetalhe[] = [];
      const confirmadosNaLista: string[] = [];
      for (const bruto of itens) {
        try {
          const r = await tx.savepoint((sp) => gravarDaLista(sp, bruto, varreduraId));
          resultados.push(r);
          if (r === null) {
            this.#log("gravacao", "item da lista sem codigo_rastreio: ignorado (não há como guardá-lo)");
            continue;
          }
          if (r.formatoInesperado) this.#log("gravacao", `${r.codigo}: formato inesperado em ${(await this.#camposInvalidos(tx, r.codigo)).join(", ")} (bruto guardado)`);
          if (r.reapareceu) this.#log("reconciliacao", `${r.codigo} reapareceu no portal (lista): marca de ausente removida`);
          if (r.regressao) this.#log("gravacao", `${r.codigo}: atualizado_em regrediu na lista; o detalhe vai confirmar`);
          else if (r.atualizadoMs !== null) confirmadosNaLista.push(r.codigo);
          const p = pedido(r);
          if (p) pedidos.push(p);
        } catch (e) {
          // Um dado inválido isola o item (a savepoint desfaz só ele). Falhas do banco repetem a página.
          const dado = erroDeDado(e);
          if (!dado) throw e;
          resultados.push(null);
          const codigo = codigoDoBruto(bruto);
          this.#log("gravacao", `${codigo ?? "item sem código"}: ignorado, o banco recusou o dado (${dado.codigo}: ${dado.mensagem}); alerta aberto`);
          if (codigo) {
            // Savepoint própria: se nem o alerta gravar, a página segue (o log acima basta).
            await tx
              .savepoint((sp) => registrarAlerta(sp, `gravacao_lista:${codigo}`, "gravacao_recusada", { origem: "lista", erro: dado.mensagem, codigo_pg: dado.codigo }, codigo))
              .catch((x: unknown) => this.#log("banco", `não consegui registrar o alerta: ${(x as Error).message}`));
          }
        }
      }
      const gravados = resultados.filter((x): x is ResultadoLista => x !== null).map((x) => `gravacao_lista:${x.codigo}`);
      if (gravados.length > 0) {
        await tx`update alertas set resolvido_em = now() where chave = any(${tx.array(gravados)}) and resolvido_em is null`;
      }
      if (confirmadosNaLista.length > 0) {
        await tx`update fila_detalhes set regressao_atualizado_em = null
          where regressao_atualizado_em is not null and codigo_rastreio in ${tx(confirmadosNaLista)}`;
      }
      if (reabrirEsgotada) await enfileirar(tx, pedidos);
      else {
        await enfileirar(tx, pedidos.filter((p) => p.prioridade <= 1));
        await enfileirar(tx, pedidos.filter((p) => p.prioridade > 1), { reabrirEsgotada: false });
      }
    });
    await this.#avaliarContrato(resultados).catch(() => {});
    return resultados;
  }

  /**
   * Mudança técnica pelo conteúdo: a maioria dos itens da página (≥ 5 itens) com o MESMO campo fora
   * do contrato é sinal estrutural; senão, a lista respondeu normalmente.
   */
  async #avaliarContrato(resultados: (ResultadoLista | null)[]): Promise<void> {
    if (!this.#vigia) return;
    const validos = resultados.filter((r): r is ResultadoLista => r !== null);
    const porCampo = new Map<string, number>();
    for (const r of validos) for (const c of r.camposInvalidos) porCampo.set(c, (porCampo.get(c) ?? 0) + 1);
    const [campo, n] = [...porCampo.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
    if (validos.length >= 5 && n > validos.length / 2) {
      await this.#vigia.sinal("lista", { codigo: "contrato", status: 200, evidencia: `campo ${campo} fora do contrato em ${n} de ${validos.length} itens` });
    } else {
      await this.#vigia.normal("lista");
    }
  }

  async #camposInvalidos(tx: Sql, codigo: string): Promise<string[]> {
    const [l] = await tx<{ campos_invalidos: string[] }[]>`select campos_invalidos from entregas where codigo_rastreio = ${codigo}`;
    return l?.campos_invalidos ?? [];
  }

  // -------------------------------------------------------------------------------------------
  // Fase B: detalhes
  // -------------------------------------------------------------------------------------------

  async #detalhe(item: ItemFila): Promise<number> {
    if (this.#inicioDetalhesMs === 0) this.#inicioDetalhesMs = Date.now();
    this.#filaTinhaItens = true;
    const codigo = item.codigo_rastreio;
    try {
      const r = await this.#portal.obterResposta("detalhe", `${this.#o.prefixoDados}/entregas/${encodeURIComponent(codigo)}`, { aceitar404: true });
      this.#falhasDoItem.delete(codigo);
      this.#detalhesRespondidos++;
      await this.#antesDeGravar?.();
      if (r.status === 404) {
        // Só o 404 `nao_encontrado` chega aqui (portal.ts). Decide pelo ESTADO, não pelo motivo do
        // item: marca ausente só se a entrega é candidata da varredura completa em curso.
        if (await marcarAusenteSeCandidata(this.#sql, codigo)) {
          this.#log("reconciliacao", `${codigo} ausente no portal (404 do detalhe depois de uma varredura completa)`);
        } else {
          // Só uma varredura completa marca a ausência (trava contra ausência em massa). Antecipa a
          // próxima, em vez de deixar a entrega como pendente por até 15 min. Só banco: a varredura
          // em si segue as regras de sempre (falha → backoff, retomada no mesmo offset).
          const antecipou = await this.#anteciparVarredura(codigo);
          this.#log("detalhes", `${codigo}: 404 (entrega não encontrada) no detalhe, fora de uma varredura completa${antecipou ? "; a próxima varredura foi antecipada para confirmar a ausência" : "; a próxima varredura confirma"}`);
        }
        await this.#fila.concluir(item);
        return 0;
      }
      const g = await gravarDetalhe(this.#sql, r.corpo, {
        codigoEsperado: codigo,
        regressaoEm: item.regressao_atualizado_em,
        varreduraId: this.#v.etapa === "candidatas" ? this.#v.id : null,
      });
      if (g.reapareceu) this.#log("reconciliacao", `${codigo} reapareceu no portal (detalhe 200): marca de ausente removida`);
      if (g.reordenado) {
        this.#log("gravacao", `${codigo}: histórico recebido fora da ordem cronológica (${g.ordemRecebida === "invertida" ? "invertido" : "misturado"}); guardado em ordem`);
      }
      await this.#vigia?.normal("detalhe").catch(() => {});
      if (g.pendente) {
        // O detalhe ainda não confirma o que a lista anuncia (atraso entre as rotas, regressão não
        // confirmada). Conta tentativa, com espera curta e crescente (5 s, 10 s, 20 s...): o atraso
        // passageiro se resolve na primeira; a pendência persistente esgota (~2,5 min) em vez de pedir
        // o detalhe a cada 5 s para sempre e de segurar a carga (fila 2–3) e a reconciliação.
        const esgotou = await this.#fila.falhar(item, "histórico pendente: o detalhe não confirma a lista", Math.min(300_000, this.#o.pendenteMs * 2 ** item.tentativas));
        if (esgotou) {
          this.#log("detalhes", `${codigo}: o detalhe continua sem confirmar a lista depois de ${item.tentativas + 1} leituras; esgotado (reabre se a entrega mudar ou a interface pedir)`);
        }
        return 0;
      }
      await this.#fila.concluir(item);
      this.#detalhesFeitos++;
      await this.#sql`update alertas set resolvido_em = now() where chave = ${`gravacao_detalhe:${codigo}`} and resolvido_em is null`;
      if (g.regressaoConfirmada) this.#log("gravacao", `${codigo}: regressão de atualizado_em confirmada pelo detalhe; o portal vence (alerta aberto)`);
      for (const a of g.alertas.filter((x) => !x.startsWith("regressao:"))) this.#log("gravacao", `alerta de fidelidade: ${a}`);
      if (item.prioridade === 0) {
        this.#log("detalhes", `${codigo}: histórico pedido pela interface ${g.mudouHistorico ? "atualizado" : "conferido, sem mudança"} (${g.ocorrencias} ocorrências)`);
      }
      await this.#progressoDetalhes();
      return 0;
    } catch (e) {
      if (e instanceof ErroEncerrando || e instanceof ErroLockPerdido || e instanceof ErroConta || e instanceof ErroLoginBloqueado) throw e;
      if (e instanceof ErroPortal && FALHAS_DO_PORTAL.has(e.tipo)) {
        if (FALHAS_QUE_PODEM_SER_DO_ITEM.has(e.tipo) && (await this.#falhaIsoladaDoItem(item, e.message))) return 0;
        await this.#fila.adiar(item, 5_000);
        throw e; // o portal está fora: o laço faz o backoff
      }
      const dado = erroDeDado(e);
      if (dado) {
        // O banco recusou o histórico (ex.: caractere nulo num texto). Sem isto o item voltaria à
        // frente da fila a cada volta e travaria a sincronização inteira. Conta tentativa e esgota.
        const esgotou = await this.#fila.falhar(item, `banco recusou o dado (${dado.codigo})`);
        await registrarAlerta(this.#sql, `gravacao_detalhe:${codigo}`, "gravacao_recusada", { origem: "detalhe", erro: dado.mensagem, codigo_pg: dado.codigo }, codigo)
          .catch((x: unknown) => this.#log("banco", `não consegui registrar o alerta: ${(x as Error).message}`));
        this.#log("gravacao", `${codigo}: o banco recusou o histórico (${dado.codigo}: ${dado.mensagem}); alerta aberto${esgotou ? "; tentativas esgotadas" : "; nova tentativa mais tarde"}`);
        return 0;
      }
      if (!(e instanceof ErroPortal)) throw e;
      const msg = e.message;
      const esgotou = await this.#fila.falhar(item, msg);
      this.#log("detalhes", `${codigo}: falha no detalhe (${msg})${esgotou ? "; tentativas esgotadas (reabre se a entrega mudar ou a interface pedir)" : "; nova tentativa mais tarde"}`);
      return 0;
    }
  }

  /**
   * Um detalhe que falha sempre (500 só nesta entrega) seria adiado sem contar tentativa para sempre,
   * gastando cota e segurando a carga e a reconciliação. Conta a falha como do item só quando OUTROS
   * detalhes responderam desde a falha anterior deste item. A prova é só a rota de detalhe: com ela
   * (ou o portal) fora, mesmo com a lista respondendo, o contador não anda e nada muda (adia e o
   * laço faz o backoff); os itens não esgotam por uma queda da rota. Devolve `true` se tratou.
   */
  async #falhaIsoladaDoItem(item: ItemFila, msg: string): Promise<boolean> {
    const codigo = item.codigo_rastreio;
    const respostas = this.#detalhesRespondidos;
    const anterior = this.#falhasDoItem.get(codigo);
    const n = anterior && respostas > anterior.respostas ? anterior.n + 1 : anterior?.n ?? 1;
    this.#falhasDoItem.set(codigo, { n, respostas });
    if (n < FALHAS_ISOLADAS_DO_ITEM) return false;
    this.#falhasDoItem.delete(codigo);
    const esgotou = await this.#fila.falhar(item, `${msg} (${n} vezes seguidas só nesta entrega, com outros detalhes respondendo)`);
    this.#log("detalhes", `${codigo}: o detalhe falhou ${n} vezes seguidas enquanto outros detalhes respondiam; conta como falha da entrega${esgotou ? "; tentativas esgotadas (reabre se a entrega mudar, na reconciliação ou se a interface pedir)" : "; nova tentativa mais tarde"}`);
    return true;
  }

  async #progressoDetalhes(): Promise<void> {
    const agora = Date.now();
    if (agora - this.#ultimoProgressoMs < this.#o.progressoMs) return;
    this.#ultimoProgressoMs = agora;
    const { pendentes } = await this.#fila.contar();
    const ritmo = this.#detalhesFeitos / Math.max(1, (agora - this.#inicioDetalhesMs) / 1000);
    const eta = pendentes > 0 && ritmo > 0 ? `; ~${duracao((pendentes / ritmo) * 1000)} restantes` : "";
    this.#log("detalhes", `${fmt(this.#detalhesFeitos)} históricos buscados (${ritmo.toFixed(1).replace(".", ",")}/s); na fila: ${fmt(pendentes)}${eta}`);
  }

  // -------------------------------------------------------------------------------------------
  // Reconciliação (etapa 9)
  // -------------------------------------------------------------------------------------------

  /** Um passo da reconciliação, se houver. Devolve `true` se fez trabalho (o laço segue sem esperar). */
  async #reconciliacao(): Promise<boolean> {
    if (!this.#c.concluida || this.#reconciliacaoMs === null) return false;
    const v = this.#v;
    if (v.etapa !== null && v.iniciadaEm && Date.now() - v.iniciadaEm.getTime() > this.#o.reconciliacaoMaxMs) {
      await this.#descartarVarredura();
      return true;
    }
    switch (v.etapa) {
      case null:
        return this.#talvezComecarVarredura();
      case "lendo":
        await this.#paginaVarredura();
        return true;
      case "candidatas":
        return this.#conferirCandidatas();
      case "painel":
        return false; // espera o próximo ciclo do incremental (ver passo())
    }
  }

  /**
   * Pede uma varredura (como o botão da interface) se não há uma em curso nem um pedido pendente e a
   * última terminou há mais de 5 min: vários 404 seguidos geram no máximo uma varredura extra. Cada
   * código antecipa no máximo uma vez por hora (só em memória): uma entrega que a lista mostra mas
   * cujo detalhe dá sempre 404 não faz as varreduras correrem a cada 5 min.
   */
  async #anteciparVarredura(codigo: string): Promise<boolean> {
    const ultima = this.#antecipadas.get(codigo);
    if (ultima !== undefined && Date.now() - ultima < 3_600_000) return false;
    const r = await this.#sql`
      update atividade_interface a set reconciliar_pedido_em = now()
      from estado_coletor e
      where a.id = 1 and e.id = 1 and e.varredura_etapa is null
        and coalesce(a.reconciliar_pedido_em <= coalesce(e.varredura_iniciada_em, '-infinity'), true)
        and coalesce(greatest(e.ultima_reconciliacao_em, e.varredura_descartada_em) < now() - interval '5 minutes', true)`;
    if (r.count === 0) return false;
    this.#antecipadas.set(codigo, Date.now());
    return true;
  }

  /**
   * Começa uma varredura se venceu o intervalo (desde o fim da anterior; a primeira, logo depois da
   * carga inicial) ou se a interface pediu (`reconciliar_pedido_em` mais novo que o início da última).
   * Nunca enquanto a carga de históricos (fila 2–3) não terminou. Tudo no relógio do banco.
   */
  async #talvezComecarVarredura(): Promise<boolean> {
    // O intervalo conta do fim da anterior, concluída OU descartada (varredura_descartada_em, 0004):
    // um descarte não faz outra varredura começar logo, nem depois de um reinício.
    const [l] = await this.#sql<{ pedido: boolean; vencida: boolean; desde_ms: number | null; carga: number }[]>`
      select coalesce(a.reconciliar_pedido_em > coalesce(e.varredura_iniciada_em, '-infinity'), false) as pedido,
        coalesce(now() >= greatest(e.ultima_reconciliacao_em, e.varredura_descartada_em) + ${this.#reconciliacaoMs} * interval '1 millisecond', true) as vencida,
        extract(epoch from now() - greatest(e.ultima_reconciliacao_em, e.varredura_descartada_em)) * 1000 as desde_ms,
        (select count(*) from fila_detalhes where estado = 'pendente' and prioridade between 2 and 3) as carga
      from estado_coletor e cross join atividade_interface a where e.id = 1 and a.id = 1`;
    if (!l || l.carga > 0) return false;
    if (!l.pedido && !l.vencida) return false;
    const motivo = l.pedido
      ? "pedida pela interface ou por um 404 do detalhe"
      : l.desde_ms === null
        ? "primeira depois da carga inicial"
        : `a última terminou há ${duracao(Number(l.desde_ms))}`;
    const [e] = await this.#sql<{ varredura_id: number; varredura_iniciada_em: Date }[]>`
      update estado_coletor set varredura_id = varredura_id + 1, varredura_offset = 0, varredura_iniciada_em = now(),
        varredura_etapa = 'lendo', varredura_total_inicial = null, varredura_passadas_complementares = 0,
        varredura_completa = null, atualizado_em = now()
      where id = 1 returning varredura_id, varredura_iniciada_em`;
    this.#v = { ...novaVarredura(), etapa: "lendo", id: e!.varredura_id, iniciadaEm: e!.varredura_iniciada_em };
    this.#log("reconciliacao", `varredura ${this.#v.id} começando (${motivo}): lista inteira por -criado_em`);
    const reabertos = await this.#fila.reabrirEsgotadas(REABRIR_ESGOTADAS_APOS_MS, REABRIR_ESGOTADAS_LIMITE);
    if (reabertos.length > 0) {
      this.#filaTinhaItens = true;
      this.#log("reconciliacao", `varredura ${this.#v.id}: ${reabertos.length} histórico(s) esgotado(s) há mais de 15 min de volta à fila, com uma tentativa (${reabertos.slice(0, 5).join(", ")}${reabertos.length > 5 ? "…" : ""})`);
    }
    return true;
  }

  /** Uma página da varredura. Uma falha sobe para o laço (backoff) e o mesmo offset é relido depois. */
  async #paginaVarredura(): Promise<void> {
    const v = this.#v;
    const { env, resultados, novoOffset, fim } = await this.#lerPaginaCriadoEm(
      v.offset,
      v.id,
      (res) =>
        res.regressao
          ? pedidoRegressao(res)
          : res.pendente
            ? { codigo: res.codigo, prioridade: 4, ordem: -(res.criadoMs ?? 0) / 1000, motivo: "reconciliacao" }
            : null,
      { reabrirEsgotada: false },
    );
    const totalInicial = v.offset === 0 ? env.total : v.totalInicial ?? env.total;
    await this.#sql`
      update estado_coletor set varredura_offset = ${novoOffset}, varredura_total_inicial = ${totalInicial}, atualizado_em = now()
      where id = 1`;
    v.offset = novoOffset;
    v.totalInicial = totalInicial;
    if (env.total === 0) v.viuTotalZero = true;
    for (const r of resultados) {
      if (!r) continue;
      if (r.nova) this.#log("reconciliacao", `${r.codigo} encontrada pela varredura (não vista antes): gravada`);
      else if (r.mudou) {
        v.divergencias++;
        this.#log("reconciliacao", `${r.codigo}: campos diferentes na lista (hash); ${r.pendente ? "histórico na fila" : "corrigida"}`);
      }
      if (r.pendente) this.#filaTinhaItens = true;
    }
    if (fim) await this.#autoverificarVarredura(env.total);
  }

  /** Completa = códigos distintos vistos ≥ `total` do início da passada (até 3 passadas complementares). */
  async #autoverificarVarredura(totalFinal: number): Promise<void> {
    const v = this.#v;
    const [l] = await this.#sql<{ n: number }[]>`select count(*) as n from entregas where visto_varredura = ${v.id}`;
    const vistos = l!.n;
    const esperado = v.totalInicial ?? totalFinal;
    if (vistos >= esperado) return this.#fimDaLeitura(true);
    if (v.passadas < this.#o.maxComplementares) {
      v.passadas++;
      await this.#sql`
        update estado_coletor set varredura_offset = 0, varredura_total_inicial = null,
          varredura_passadas_complementares = ${v.passadas}, atualizado_em = now() where id = 1`;
      v.offset = 0;
      v.totalInicial = null;
      this.#log("reconciliacao", `varredura ${v.id}: ${fmt(vistos)} de ${fmt(esperado)} vistas; passada complementar ${v.passadas}/${this.#o.maxComplementares}`);
      return;
    }
    this.#log("reconciliacao", `varredura ${v.id} incompleta: ${fmt(vistos)} de ${fmt(esperado)} vistas depois de ${v.passadas} passadas complementares; nenhuma ausência será marcada`);
    return this.#fimDaLeitura(false);
  }

  /**
   * Fim da leitura: relê o detalhe das não finais (única forma de ver uma ocorrência inserida no meio
   * do histórico) e, se a leitura foi completa, escolhe as candidatas a ausente.
   */
  async #fimDaLeitura(completa: boolean): Promise<void> {
    const v = this.#v;
    v.completa = completa;
    await this.#sql`update estado_coletor set varredura_completa = ${completa}, atualizado_em = now() where id = 1`;
    const naoFinais = await this.#sql<{ codigo_rastreio: string }[]>`
      select codigo_rastreio from entregas
      where not ausente_no_portal and (status is null or status not in ('entregue', 'devolvida', 'cancelada'))`;
    v.naoFinais = naoFinais.length;

    let etapa: EtapaVarredura = "painel";
    if (completa) {
      const candidatas = await this.#sql<{ codigo_rastreio: string }[]>`
        select e.codigo_rastreio from entregas e, estado_coletor s
        where s.id = 1 and not e.ausente_no_portal and e.visto_em < s.varredura_iniciada_em`;
      const [{ base }] = await this.#sql<{ base: number }[]>`select count(*) as base from entregas where not ausente_no_portal`;
      v.candidatas = candidatas.length;
      const totalZero = v.viuTotalZero || v.totalInicial === 0;
      if (candidatas.length > 0 && (totalZero || candidatas.length > base * TRAVA_AUSENCIA)) {
        // Trava contra ausência em massa (ex.: lista vazia em manutenção): não marca nenhuma.
        await registrarAlerta(this.#sql, "varredura_suspeita", "varredura_suspeita", {
          varredura: v.id, candidatas: candidatas.length, base, total: v.totalInicial,
        });
        this.#log(
          "reconciliacao",
          `varredura ${v.id} suspeita: ${fmt(candidatas.length)} de ${fmt(base)} entregas não vistas${totalZero ? " (a lista respondeu total 0)" : ""}; ` +
            `nenhuma marcada como ausente (alerta aberto)`,
        );
      } else {
        await this.#sql`update alertas set resolvido_em = now() where chave = 'varredura_suspeita' and resolvido_em is null`;
        if (candidatas.length > 0) {
          // Aqui SIM reabre `esgotada` (diferente das divergências e das releituras): confirmar a
          // ausência exige o detalhe. Custo limitado: no máximo 5% da base (trava), uma vez por varredura.
          // `ordem: -1`: as candidatas vão antes das releituras das não finais (mesma prioridade), porque
          // a varredura espera por elas para seguir ao painel.
          await this.#fila.enfileirar(candidatas.map((x) => ({ codigo: x.codigo_rastreio, prioridade: 4, ordem: -1, motivo: "ausencia" })));
          this.#filaTinhaItens = true;
          this.#log("reconciliacao", `varredura ${v.id}: ${candidatas.length} candidata(s) a ausente (não vistas nesta varredura); confirmando pelo detalhe`);
          etapa = "candidatas";
        }
      }
    }
    // Depois das candidatas: uma não final que também é candidata fica com a ordem dela (-1).
    await this.#fila.enfileirar(
      naoFinais.map((x) => ({ codigo: x.codigo_rastreio, prioridade: 4, motivo: "reconciliacao" })),
      { reabrirEsgotada: false },
    );
    if (naoFinais.length > 0) this.#filaTinhaItens = true;
    await this.#definirEtapa(etapa);
  }

  /** Espera os detalhes das candidatas (pendentes na fila); então passa ao painel. */
  async #conferirCandidatas(): Promise<boolean> {
    const [l] = await this.#sql<{ n: number }[]>`
      select count(*) as n from entregas e join fila_detalhes f using (codigo_rastreio), estado_coletor s
      where s.id = 1 and f.estado = 'pendente' and not e.ausente_no_portal and e.visto_em < s.varredura_iniciada_em`;
    if (l!.n > 0) return false;
    await this.#definirEtapa("painel");
    return true;
  }

  async #definirEtapa(etapa: EtapaVarredura): Promise<void> {
    await this.#sql`update estado_coletor set varredura_etapa = ${etapa}, atualizado_em = now() where id = 1`;
    this.#v.etapa = etapa;
  }

  /**
   * I10: `por_status` do painel × contagem local das não ausentes (status nulo à parte). O alerta
   * `contagem_divergente` exige a mesma divergência em 2 varreduras seguidas; igualdade resolve.
   */
  async #conferirPainel(): Promise<void> {
    let portal: Record<string, number>;
    try {
      portal = await this.#portal.painelPorStatus(this.#o.prefixoDados);
    } catch (e) {
      if (!(e instanceof ErroPortal)) throw e;
      // Uma tentativa só: a varredura conclui sem a conferência (painel_confere = null), em vez de
      // ficar presa na etapa 'painel' repetindo a rota a cada ciclo do incremental.
      this.#log("reconciliacao", `painel não lido (${e.message}); a varredura conclui sem a conferência de contagem`);
      return this.#concluirVarredura(null);
    }
    await this.#antesDeGravar?.();
    const linhas = await this.#sql<{ status: string | null; n: number }[]>`
      select status, count(*) as n from entregas where not ausente_no_portal group by status`;
    const local: Record<string, number> = {};
    let semStatus = 0;
    for (const x of linhas) {
      if (x.status === null) semStatus = x.n;
      else local[x.status] = x.n;
    }
    const div = compararContagens(local, portal);
    const confere = Object.keys(div).length === 0;
    const [e] = await this.#sql<{ contagem_divergencia_anterior: Divergencia | null; contagem_divergente_ciclos: number }[]>`
      select contagem_divergencia_anterior, contagem_divergente_ciclos from estado_coletor where id = 1`;
    const ciclos = confere ? 0 : mesmaDivergencia(div, e!.contagem_divergencia_anterior) ? e!.contagem_divergente_ciclos + 1 : 1;
    await this.#sql`
      update estado_coletor set painel_por_status = ${this.#sql.json(portal)}, contagem_divergente_ciclos = ${ciclos},
        contagem_divergencia_anterior = ${confere ? null : this.#sql.json(div)}, atualizado_em = now()
      where id = 1`;
    const texto = descreverDivergencia(div, local, portal);
    const nulos = semStatus > 0 ? ` (${fmt(semStatus)} sem status válido, fora da conta)` : "";
    if (confere) {
      await this.#sql`update alertas set resolvido_em = now() where chave = 'contagem_divergente' and resolvido_em is null`;
    } else if (ciclos >= 2) {
      await registrarAlerta(this.#sql, "contagem_divergente", "contagem_divergente", { divergencia: div, local, portal, sem_status: semStatus, varreduras: ciclos });
      this.#log("reconciliacao", `contagem diferente do painel pela ${ciclos}ª varredura seguida: ${texto} (nossa × portal)${nulos}; alerta aberto`);
    } else {
      // A divergência mudou: o alerta aberto descrevia outra; resolve (reabre se a nova se repetir).
      const resolvido = await this.#sql`update alertas set resolvido_em = now() where chave = 'contagem_divergente' and resolvido_em is null`;
      this.#log(
        "reconciliacao",
        `contagem diferente do painel: ${texto} (nossa × portal)${nulos}; confere de novo na próxima varredura` +
          (resolvido.count > 0 ? " (a divergência mudou: alerta anterior resolvido)" : ""),
      );
    }
    await this.#concluirVarredura(confere);
  }

  async #concluirVarredura(painelConfere: boolean | null): Promise<void> {
    const v = this.#v;
    const [l] = await this.#sql<{ entregas: number; marcadas: number; duracao_ms: number }[]>`
      select (select count(*) from entregas where visto_varredura = s.varredura_id) as entregas,
        (select count(*) from entregas where ausente_desde >= s.varredura_iniciada_em) as marcadas,
        extract(epoch from now() - s.varredura_iniciada_em) * 1000 as duracao_ms
      from estado_coletor s where s.id = 1`;
    const duracaoMs = Number(l!.duracao_ms);
    const resumo = {
      varredura: v.id,
      completa: v.completa,
      entregas: l!.entregas,
      divergencias: v.divergencias,
      candidatas: v.candidatas,
      ausentes_marcadas: l!.marcadas,
      nao_finais_releitura: v.naoFinais,
      painel_confere: painelConfere,
      duracao_s: Math.round(duracaoMs / 1000),
    };
    await this.#sql`
      update estado_coletor set varredura_etapa = null, ultima_reconciliacao_em = now(),
        ultima_reconciliacao_resumo = ${this.#sql.json(resumo)}, atualizado_em = now()
      where id = 1`;
    v.etapa = null;
    this.#log(
      "reconciliacao",
      `varredura ${v.id} concluída em ${duracao(duracaoMs)}: ${fmt(resumo.entregas)} entregas, ${resumo.divergencias} divergência(s); ` +
        `${resumo.candidatas} candidata(s) a ausente${resumo.ausentes_marcadas ? ` (${resumo.ausentes_marcadas} marcada(s))` : ""}; ` +
        `${resumo.nao_finais_releitura} não finais na fila para releitura; painel ${painelConfere === null ? "não lido" : painelConfere ? "confere" : "diverge"}` +
        (v.completa ? "" : " (leitura incompleta)"),
    );
  }

  /** Mais de 30 min sem concluir: descarta (sem marcar nada); a próxima espera o intervalo. */
  async #descartarVarredura(): Promise<void> {
    const v = this.#v;
    await this.#sql`update estado_coletor set varredura_etapa = null, varredura_descartada_em = now(), atualizado_em = now() where id = 1`;
    v.etapa = null;
    this.#log(
      "reconciliacao",
      `varredura ${v.id} descartada: ${duracao(Date.now() - (v.iniciadaEm?.getTime() ?? Date.now()))} sem concluir (portal instável?); ` +
        `nenhuma ausência marcada; a próxima em ${duracao(this.#reconciliacaoMs as number)}`,
    );
  }

  // -------------------------------------------------------------------------------------------
  // Incremental
  // -------------------------------------------------------------------------------------------

  /**
   * Quando o próximo ciclo vence: último ciclo + intervalo da política, recalculado a cada passo.
   * Assim, se a interface abrir no meio de uma espera de 30 s, o ciclo vem antes (nunca antes do
   * mínimo da política). O relógio, o sorteio e a leitura de `atividade_interface` são daqui.
   */
  async #proximoIncremental(): Promise<number> {
    if (this.#faixaFixa) {
      const [min, max] = this.#faixaFixa;
      return this.#ultimoCicloEm + min + this.#sorteio * (max - min);
    }
    const agora = Date.now();
    if (agora - this.#interfaceLidaEm >= 2_000) {
      this.#interfaceLidaEm = agora;
      const [l] = await this.#sql<{ ativa_em: Date | null }[]>`select ativa_em from atividade_interface where id = 1`.catch(() => []);
      this.#interfaceAtivaEm = l?.ativa_em?.getTime() ?? null;
    }
    const intervalo = proximoIntervalo(
      { agora, ultimaMudancaEm: this.#ultimaMudancaEm, interfaceAtivaEm: this.#interfaceAtivaEm, modo: this.#modo, sorteio: this.#sorteio },
      this.#ritmo,
    );
    return this.#ultimoCicloEm + intervalo;
  }

  async #incremental(): Promise<void> {
    const marca = this.#c.marca as number;
    const desde = marca - this.#o.margemMs;
    const desdeIso = encodeURIComponent(new Date(desde).toISOString());
    let maior = marca;
    let relogioPortal: number | null = null;
    const mudancas: string[] = [];
    let novas = 0;
    let lidas = 0;
    for (let pagina = 1; ; pagina++) {
      const r = await this.#portal.obterResposta(
        "lista",
        `${this.#o.prefixoDados}/entregas?ordenar=-atualizado_em&por_pagina=${this.#o.porPagina}&pagina=${pagina}&atualizado_desde=${desdeIso}`,
      );
      await this.#antesDeGravar?.();
      const env = await this.#portal.validar("lista", r.corpo, ListaEntregasBruta);
      relogioPortal = r.dataPortalMs ?? relogioPortal;
      let abaixo = false;
      const resultados = await this.#gravarPagina(env.itens, null, (res) => {
        if (res.regressao) return pedidoRegressao(res);
        return res.pendente && res.visivel ? { codigo: res.codigo, prioridade: 1, motivo: "incremental" } : null;
      });
      for (const res of resultados) {
        if (!res) continue;
        lidas++;
        if (res.atualizadoMs !== null) {
          if (res.atualizadoMs < desde) abaixo = true; // o filtro não foi respeitado: a ordem decrescente garante o fim
          else maior = Math.max(maior, res.atualizadoMs);
        }
        if (res.nova) {
          novas++;
          mudancas.push(`${res.codigo} nova (${res.statusDepois ?? "?"})`);
        } else if (res.mudou) {
          mudancas.push(res.statusAntes !== res.statusDepois ? `${res.codigo} ${res.statusAntes} → ${res.statusDepois}` : `${res.codigo} atualizada`);
        }
      }
      if (abaixo || env.itens.length === 0 || pagina >= env.total_paginas) break;
    }
    // A marca avança para o maior atualizado_em visto, limitada pelo relógio do portal (data futura não a cega).
    const limite = relogioPortal ?? Date.now();
    const nova = Math.max(marca, Math.min(maior, limite));
    await this.#antesDeGravar?.();
    await this.#sql`
      update estado_coletor set marca_incremental = ${new Date(nova)}, ultimo_ciclo_em = now(), atualizado_em = now()
      where id = 1`;
    this.#c.marca = nova;
    if (mudancas.length > 0) {
      this.#ultimaMudancaEm = Date.now();
      const lista = mudancas.slice(0, 5).join("; ") + (mudancas.length > 5 ? `; e mais ${mudancas.length - 5}` : "");
      this.#log("incremental", `${mudancas.length} mudança(s)${novas ? ` (${novas} nova(s))` : ""}: ${lista}`);
      this.#filaTinhaItens = true;
    }
    // Só na primeira vez: a entrega com data futura volta em todo ciclo enquanto o futuro não chega.
    if (maior > limite && !this.#avisouFuturo) {
      this.#log("incremental", `atualizado_em no futuro visto; marca limitada ao relógio do portal (${new Date(limite).toISOString()})`);
    }
    this.#avisouFuturo = maior > limite;
    void lidas;
  }
}

/** `codigo_rastreio` de um item bruto da lista, se for texto (para o alerta de um item recusado). */
function codigoDoBruto(bruto: unknown): string | null {
  const c = (bruto as { codigo_rastreio?: unknown } | null)?.codigo_rastreio;
  return typeof c === "string" && c.length > 0 ? c.replaceAll("\u0000", "") : null;
}
