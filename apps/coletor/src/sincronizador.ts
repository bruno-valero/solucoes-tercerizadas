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
 *   5. demais detalhes (fila, prioridades 2–4: não finais, finais, reconciliação).
 * A fase A vem antes dos detalhes 2–4, para a lista ficar disponível enquanto a fila de históricos roda.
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
import { gravarDaLista, gravarDetalhe, type ResultadoLista } from "./repositorio.ts";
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

/** Erros do portal inteiro (não do item): adiam o item sem contar tentativa e sobem para o laço. */
const FALHAS_DO_PORTAL = new Set(["manutencao", "rede", "timeout", "limite", "sessao", "mudanca", "http_5xx"]);

const fmt = (n: number) => n.toLocaleString("pt-BR");

function pedidoRegressao(res: ResultadoLista): PedidoDetalhe {
  return { codigo: res.codigo, prioridade: 1, motivo: "regressao", regressaoEm: res.atualizadoMs ?? undefined };
}

export class Sincronizador {
  readonly #sql: Conexao;
  readonly #portal: Portal;
  readonly #log: Log;
  readonly #fila: Fila;
  readonly #o: Required<Omit<OpcoesSincronizador, "fila" | "modo" | "ritmo" | "incrementalMs" | "vigia" | "antesDeGravar">>;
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
  #ultimoProgressoMs = 0;
  #filaTinhaItens = false;
  #avisouFuturo = false;
  #complementares = 0;
  #vaziaAvisada = 0;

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
    };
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
      }[]
    >`select fase_a_concluida, fase_a_offset, fase_a_total_inicial, fase_a_iniciada_em, fase_a_complementar, fase_a_passadas_complementares,
        varredura_id, marca_incremental from estado_coletor where id = 1`;
    if (!l) return;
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
    const pp = this.#porPagina;
    const pagina = Math.floor(this.#c.offset / pp) + 1;
    const r = await this.#portal.obterResposta("lista", `${this.#o.prefixoDados}/entregas?ordenar=-criado_em&por_pagina=${this.#o.porPagina}&pagina=${pagina}`);
    await this.#antesDeGravar?.();
    const env = await this.#portal.validar("lista", r.corpo, ListaEntregasBruta);
    this.#porPagina = env.por_pagina;
    const inicioPagina = (pagina - 1) * env.por_pagina;
    // Se o por_pagina mudou e o offset ficou no meio de uma página, os já lidos são relidos (o upsert é idempotente).
    const itens = env.itens;

    const totalInicial = this.#c.offset === 0 ? env.total : this.#c.totalInicial ?? env.total;
    const iniciadaEm = this.#c.iniciadaEm ?? new Date(r.dataPortalMs ?? r.recebidaEmMs);
    const marca = this.#c.marca ?? iniciadaEm.getTime();
    const resultados = await this.#gravarPagina(itens, this.#c.varreduraId, (res) =>
      res.regressao
        ? pedidoRegressao(res)
        : res.pendente
          ? { codigo: res.codigo, prioridade: res.final ? 3 : 2, ordem: -(res.criadoMs ?? 0) / 1000, motivo: "carga" }
          : null,
    );
    const novoOffset = Math.max(this.#c.offset, inicioPagina + itens.length);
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

  /** Grava os itens de uma página numa transação (uma savepoint por item) e enfileira os detalhes. */
  async #gravarPagina(
    itens: unknown[],
    varreduraId: number | null,
    pedido: (r: ResultadoLista) => PedidoDetalhe | null,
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
          if (r.regressao) this.#log("gravacao", `${r.codigo}: atualizado_em regrediu na lista; o detalhe vai confirmar`);
          else if (r.atualizadoMs !== null) confirmadosNaLista.push(r.codigo);
          const p = pedido(r);
          if (p) pedidos.push(p);
        } catch (e) {
          // Um dado inválido isola o item. Falhas do banco devem repetir a página.
          const codigo = (e as { code?: string }).code;
          if (!codigo || !/^(22|23)/.test(codigo)) throw e;
          resultados.push(null);
          this.#log("gravacao", `item ignorado por erro ao gravar: ${(e as Error).message}`);
        }
      }
      if (confirmadosNaLista.length > 0) {
        await tx`update fila_detalhes set regressao_atualizado_em = null
          where regressao_atualizado_em is not null and codigo_rastreio in ${tx(confirmadosNaLista)}`;
      }
      await enfileirar(tx, pedidos);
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
      await this.#antesDeGravar?.();
      if (r.status === 404) {
        // Candidata a ausente: só a reconciliação (varredura completa sem erro + 404) a marca.
        this.#log("detalhes", `${codigo}: 404 no detalhe; candidata a ausente (a reconciliação decide)`);
        await this.#fila.concluir(item);
        return 0;
      }
      const g = await gravarDetalhe(this.#sql, r.corpo, { codigoEsperado: codigo, regressaoEm: item.regressao_atualizado_em });
      await this.#vigia?.normal("detalhe").catch(() => {});
      if (g.pendente) {
        await this.#fila.adiar(item, 5_000);
        return 0;
      }
      await this.#fila.concluir(item);
      this.#detalhesFeitos++;
      if (g.regressaoConfirmada) this.#log("gravacao", `${codigo}: regressão de atualizado_em confirmada pelo detalhe; o portal vence (alerta aberto)`);
      for (const a of g.alertas.filter((x) => !x.startsWith("regressao:"))) this.#log("gravacao", `alerta de fidelidade: ${a}`);
      if (item.prioridade === 0) this.#log("detalhes", `${codigo}: histórico pedido pela interface atualizado (${g.ocorrencias} ocorrências)`);
      await this.#progressoDetalhes();
      return 0;
    } catch (e) {
      if (e instanceof ErroEncerrando || e instanceof ErroLockPerdido || e instanceof ErroConta || e instanceof ErroLoginBloqueado) throw e;
      if (e instanceof ErroPortal && FALHAS_DO_PORTAL.has(e.tipo)) {
        await this.#fila.adiar(item, 5_000);
        throw e; // o portal está fora: o laço faz o backoff
      }
      if (!(e instanceof ErroPortal)) throw e;
      const msg = e.message;
      const esgotou = await this.#fila.falhar(item, msg);
      this.#log("detalhes", `${codigo}: falha no detalhe (${msg})${esgotou ? "; tentativas esgotadas (reabre se a entrega mudar ou a interface pedir)" : "; nova tentativa mais tarde"}`);
      return 0;
    }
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
