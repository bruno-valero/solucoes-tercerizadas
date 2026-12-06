/**
 * Gravação das entregas (`entregas`, `ocorrencias`) e alertas de fidelidade (só o grupo S de
 * docs/modelo/invariantes.md: nunca regra de negócio).
 *
 * Regras (docs/plano/dados.md e sincronizacao.md):
 * - upsert por `codigo_rastreio` (I1). O BRUTO vem sempre da LISTA; o detalhe só troca o histórico.
 *   Exceção: entrega vista primeiro pelo detalhe ganha um bruto provisório (o detalhe sem `ocorrencias`);
 * - `hash_lista` = `hashEntregaLista(bruto)` (campos do contrato, chaves ordenadas);
 * - validação CAMPO A CAMPO: campo com formato inesperado mantém o valor tipado anterior (nulo se a
 *   entrega é nova), a entrega fica `formato_inesperado` com `campos_invalidos`, e a marca some quando o
 *   item volta correto. Um item nunca derruba a página (cada um numa savepoint);
 * - `sincronizado_em = now()` SÓ quando muda algo visível (hash, histórico, `historico_pendente`,
 *   `formato_inesperado`, `ausente_no_portal`); `visto_em` (e `visto_varredura`) sempre;
 * - `historico_pendente` = `atualizado_em ≠ historico_ate` OU `ultima_ocorrencia` da lista fora do histórico guardado;
 * - `atualizado_em` que regride na lista NÃO é aplicado: pede-se o detalhe (prioridade 1). Se o detalhe
 *   confirmar, o portal vence (o detalhe é aplicado como estado) e o log e um alerta registram;
 * - histórico substituído por inteiro, na mesma transação da entrega, SEMPRE em ordem cronológica
 *   (`ordenarHistorico`: a ordem é nossa; receber fora de ordem é só log e contador, nunca alerta);
 * - I8 (`historico_reescrito`): só quando um evento guardado SUMIU do histórico novo;
 * - ausência (etapa 9): só a reconciliação marca `ausente_no_portal`; QUALQUER leitura que devolva a
 *   entrega (lista, inclusive no caminho de regressão, ou detalhe 200) limpa a marca e resolve o
 *   alerta `ausente:<código>`.
 */
import type { Conexao } from "@rotacerta/banco";
import { EntregaResumo, Ocorrencia, hashEntregaLista } from "@rotacerta/contratos";
import { ErroPortal, truncar } from "./erros.ts";
import { registrarAlerta, type Sql } from "./estado.ts";

/** Campos de topo do contrato da lista, na ordem do schema. */
const CAMPOS = Object.keys(EntregaResumo.shape) as (keyof typeof EntregaResumo.shape)[];

/** Colunas tipadas de `entregas` (fora a chave). */
interface Tipadas {
  nota_fiscal: string | null;
  pedido_cliente: string | null;
  destinatario_nome: string | null;
  destinatario_cidade: string | null;
  destinatario_uf: string | null;
  origem_cidade: string | null;
  origem_uf: string | null;
  peso_kg: number | string | null;
  volumes: number | null;
  valor_mercadoria: number | string | null;
  valor_frete: number | string | null;
  status: string | null;
  previsao_entrega: string | null;
  entregue_em: Date | null;
  criado_em: Date | null;
  atualizado_em: Date | null;
  ultima_ocorrencia: unknown;
}

/** Quais colunas cada campo do contrato alimenta. */
const COLUNAS_DO_CAMPO: Record<string, (keyof Tipadas)[]> = {
  nota_fiscal: ["nota_fiscal"],
  pedido_cliente: ["pedido_cliente"],
  destinatario: ["destinatario_nome", "destinatario_cidade", "destinatario_uf"],
  origem: ["origem_cidade", "origem_uf"],
  peso_kg: ["peso_kg"],
  volumes: ["volumes"],
  valor_mercadoria: ["valor_mercadoria"],
  valor_frete: ["valor_frete"],
  status: ["status"],
  previsao_entrega: ["previsao_entrega"],
  entregue_em: ["entregue_em"],
  criado_em: ["criado_em"],
  atualizado_em: ["atualizado_em"],
  ultima_ocorrencia: ["ultima_ocorrencia"],
};

const data = (v: unknown): Date | null => (typeof v === "string" ? new Date(v) : null);

/** Valores tipados de um campo válido. */
function colunasDe(campo: string, v: unknown): Partial<Tipadas> {
  const o = v as Record<string, string>;
  switch (campo) {
    case "destinatario":
      return { destinatario_nome: o.nome, destinatario_cidade: o.cidade, destinatario_uf: o.uf };
    case "origem":
      return { origem_cidade: o.cidade, origem_uf: o.uf };
    case "entregue_em":
    case "criado_em":
    case "atualizado_em":
      return { [campo]: data(v) };
    case "ultima_ocorrencia":
      return { ultima_ocorrencia: v ?? null };
    default:
      return { [campo]: v as never };
  }
}

export interface Validacao {
  codigo: string | null;
  /** Campos de topo que faltaram ou vieram fora do formato. */
  invalidos: string[];
  /** Colunas novas dos campos válidos. */
  novas: Partial<Tipadas>;
  /** `atualizado_em` do item, se válido (ms). */
  atualizadoMs: number | null;
  /** `criado_em` do item, se válido (ms). */
  criadoMs: number | null;
}

/** Valida campo a campo. O código precisa ser texto não vazio; o resto é tolerado. */
export function validarItem(bruto: unknown): Validacao {
  const obj = typeof bruto === "object" && bruto !== null && !Array.isArray(bruto) ? (bruto as Record<string, unknown>) : {};
  const codigo = typeof obj.codigo_rastreio === "string" && obj.codigo_rastreio.trim() !== "" ? obj.codigo_rastreio : null;
  const invalidos: string[] = [];
  const novas: Partial<Tipadas> = {};
  for (const campo of CAMPOS) {
    if (campo === "codigo_rastreio") continue;
    const r = EntregaResumo.shape[campo].safeParse(obj[campo]);
    if (r.success) Object.assign(novas, colunasDe(campo, r.data));
    else invalidos.push(campo);
  }
  return {
    codigo,
    invalidos,
    novas,
    atualizadoMs: novas.atualizado_em ? novas.atualizado_em.getTime() : null,
    criadoMs: novas.criado_em ? novas.criado_em.getTime() : null,
  };
}

/** Projeção comparável de uma ocorrência (lista ou histórico): os 4 campos, como texto. */
function chaveOcorrencia(o: unknown): string | null {
  if (typeof o !== "object" || o === null) return null;
  const x = o as Record<string, unknown>;
  return JSON.stringify([x.tipo ?? null, x.descricao ?? null, x.local ?? null, x.ocorrido_em ?? null]);
}

/** Como o histórico chegou do portal, em relação à ordem cronológica por `ocorrido_em`. */
export type OrdemRecebida = "cronologica" | "invertida" | "misturada";

/**
 * Ordem do histórico (decisão do candidato): a ordem é responsabilidade NOSSA, não do portal. O
 * coletor guarda sempre em ordem cronológica por `ocorrido_em`, com desempate estável pela ordem
 * recebida; uma sequência inteira não crescente (com ao menos uma queda) é desinvertida antes, para
 * os empates não ficarem trocados. Receber fora de ordem não é erro do portal nem mudança técnica:
 * só log e contador (`historicos_reordenados`).
 */
export function ordenarHistorico<T>(itens: readonly T[]): { historico: readonly T[]; ordem: OrdemRecebida } {
  const tempo = (o: T) => {
    const t = Date.parse((o as Partial<Ocorrencia> | null)?.ocorrido_em ?? "");
    return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
  };
  const tempos = itens.map(tempo);
  const crescente = tempos.every((t, i) => i === 0 || t >= tempos[i - 1]!);
  if (crescente) return { historico: itens, ordem: "cronologica" };
  const invertida = tempos.every((t, i) => i === 0 || t <= tempos[i - 1]!);
  const base = invertida ? itens.toReversed() : itens;
  // Array.prototype.sort é estável: empates ficam na ordem recebida (desinvertida).
  const historico = base.map((o, i) => ({ o, i, t: tempo(o) })).sort((a, b) => a.t - b.t || a.i - b.i).map((x) => x.o);
  return { historico, ordem: invertida ? "invertida" : "misturada" };
}

/** Chaves (4 campos) que estavam em `antes` e faltam em `depois`, contando repetições. */
function eventosQueSumiram(antes: readonly unknown[], depois: readonly unknown[]): string[] {
  const restantes = new Map<string, number>();
  for (const o of depois) {
    const k = chaveOcorrencia(o) ?? "null";
    restantes.set(k, (restantes.get(k) ?? 0) + 1);
  }
  const sumiram: string[] = [];
  for (const o of antes) {
    const k = chaveOcorrencia(o) ?? "null";
    const n = restantes.get(k) ?? 0;
    if (n > 0) restantes.set(k, n - 1);
    else sumiram.push(k);
  }
  return sumiram;
}

interface Existente extends Tipadas {
  hash_lista: string;
  historico_ate: Date | null;
  historico_pendente: boolean;
  formato_inesperado: boolean;
  campos_invalidos: string[];
  ausente_no_portal: boolean;
  /** Brutos das ocorrências guardadas (para saber se a `ultima_ocorrencia` da lista já está no histórico). */
  guardadas: unknown[] | null;
}

async function lerExistente(tx: Sql, codigo: string): Promise<Existente | undefined> {
  const [l] = await tx<Existente[]>`
    select e.nota_fiscal, e.pedido_cliente, e.destinatario_nome, e.destinatario_cidade, e.destinatario_uf,
      e.origem_cidade, e.origem_uf, e.peso_kg, e.volumes, e.valor_mercadoria, e.valor_frete, e.status,
      e.previsao_entrega, e.entregue_em, e.criado_em, e.atualizado_em, e.ultima_ocorrencia,
      e.hash_lista, e.historico_ate, e.historico_pendente, e.formato_inesperado, e.campos_invalidos, e.ausente_no_portal,
      (select array_agg(o.bruto order by o.seq) from ocorrencias o where o.codigo_rastreio = e.codigo_rastreio) as guardadas
    from entregas e where e.codigo_rastreio = ${codigo}
    for update`;
  return l;
}

const VAZIAS: Tipadas = {
  nota_fiscal: null,
  pedido_cliente: null,
  destinatario_nome: null,
  destinatario_cidade: null,
  destinatario_uf: null,
  origem_cidade: null,
  origem_uf: null,
  peso_kg: null,
  volumes: null,
  valor_mercadoria: null,
  valor_frete: null,
  status: null,
  previsao_entrega: null,
  entregue_em: null,
  criado_em: null,
  atualizado_em: null,
  ultima_ocorrencia: null,
};

function pegarTipadas(e: Existente | undefined): Tipadas {
  if (!e) return { ...VAZIAS };
  const t = {} as Record<string, unknown>;
  for (const k of Object.keys(VAZIAS)) t[k] = e[k as keyof Tipadas];
  return t as unknown as Tipadas;
}

const mesmoInstante = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/**
 * O histórico guardado está atrasado em relação ao que a lista anuncia? Sim se `atualizado_em` difere
 * do `historico_ate`, ou se a `ultima_ocorrencia` da lista NÃO ESTÁ no histórico guardado. Basta estar
 * presente, não precisa ser a última: guardamos em ordem cronológica, e a última anunciada pelo
 * portal pode ser uma ocorrência retroativa que, ordenada, fica antes de outras. (Exigir que fosse a
 * última deixaria essa entrega pendente para sempre, pedindo o detalhe a cada 5 s.)
 */
function pendenteDe(t: Tipadas, historicoAte: Date | null, guardadas: readonly unknown[] | null): boolean {
  if (!historicoAte) return true;
  if (!mesmoInstante(t.atualizado_em, historicoAte)) return true;
  if (t.ultima_ocorrencia === null || t.ultima_ocorrencia === undefined) return false;
  const chave = chaveOcorrencia(t.ultima_ocorrencia);
  return !(guardadas ?? []).some((o) => chaveOcorrencia(o) === chave);
}

export interface ResultadoLista {
  codigo: string;
  nova: boolean;
  /** O hash dos campos do contrato mudou (ou a entrega é nova). */
  mudou: boolean;
  /** Algo visível mudou (o `sincronizado_em` andou). */
  visivel: boolean;
  /** O histórico precisa ser buscado (detalhe). */
  pendente: boolean;
  /** `atualizado_em` regrediu: nada aplicado; o detalhe deve confirmar. */
  regressao: boolean;
  statusAntes: string | null;
  statusDepois: string | null;
  formatoInesperado: boolean;
  /** Status final conhecido (prioridade 3 na carga). */
  final: boolean;
  criadoMs: number | null;
  atualizadoMs: number | null;
  /** Campos fora do formato neste item (para o detector de mudança técnica). */
  camposInvalidos: string[];
  /** Estava marcada como ausente no portal e voltou a aparecer (a marca foi limpa). */
  reapareceu: boolean;
}

/** Limpa a marca de ausência e resolve o alerta (a entrega voltou a aparecer no portal). */
async function limparAusencia(tx: Sql, codigo: string): Promise<void> {
  await tx`update entregas set ausente_no_portal = false, ausente_desde = null, sincronizado_em = now()
    where codigo_rastreio = ${codigo} and ausente_no_portal`;
  await tx`update alertas set resolvido_em = now() where chave = ${`ausente:${codigo}`} and resolvido_em is null`;
}

const FINAIS = new Set(["entregue", "devolvida", "cancelada"]);

/**
 * Upsert de um item da LISTA. `varreduraId`: grava `visto_varredura` (fase A e varreduras).
 * Devolve `null` se o item não tem código (não há como guardá-lo; quem chama registra).
 */
export async function gravarDaLista(tx: Sql, bruto: unknown, varreduraId: number | null): Promise<ResultadoLista | null> {
  const v = validarItem(bruto);
  if (!v.codigo) return null;
  const existente = await lerExistente(tx, v.codigo);
  const antes = pegarTipadas(existente);

  if (existente && v.atualizadoMs !== null && existente.atualizado_em && v.atualizadoMs < existente.atualizado_em.getTime()) {
    // Regressão: não aplica; só registra o avistamento (e o reaparecimento). O detalhe confirma (ver gravarDetalhe).
    await tx`update entregas set visto_em = now(), visto_varredura = coalesce(${varreduraId}, visto_varredura)
      where codigo_rastreio = ${v.codigo}`;
    if (existente.ausente_no_portal) await limparAusencia(tx, v.codigo);
    return {
      codigo: v.codigo,
      nova: false,
      mudou: false,
      visivel: false,
      pendente: true,
      regressao: true,
      statusAntes: existente.status,
      statusDepois: existente.status,
      formatoInesperado: existente.formato_inesperado,
      final: FINAIS.has(existente.status ?? ""),
      criadoMs: existente.criado_em?.getTime() ?? null,
      atualizadoMs: v.atualizadoMs,
      camposInvalidos: v.invalidos,
      reapareceu: existente.ausente_no_portal,
    };
  }

  const t: Tipadas = { ...antes, ...v.novas };
  const formato = v.invalidos.length > 0;
  const hash = hashEntregaLista(bruto);
  const pendente = pendenteDe(t, existente?.historico_ate ?? null, existente?.guardadas ?? null);
  const mudou = !existente || existente.hash_lista !== hash;
  const visivel =
    mudou ||
    !existente ||
    existente.historico_pendente !== pendente ||
    existente.formato_inesperado !== formato ||
    existente.ausente_no_portal;

  const linha = {
    codigo_rastreio: v.codigo,
    ...t,
    ultima_ocorrencia: t.ultima_ocorrencia === null ? null : tx.json(t.ultima_ocorrencia as never),
    bruto: tx.json(bruto as never),
    hash_lista: hash,
    historico_pendente: pendente,
    formato_inesperado: formato,
    campos_invalidos: v.invalidos,
  };
  if (!existente) {
    await tx`insert into entregas ${tx({ ...linha, visto_varredura: varreduraId })}`;
  } else {
    await tx`
      update entregas set ${tx(linha, Object.keys(linha).filter((k) => k !== "codigo_rastreio") as never)},
        ausente_no_portal = false, ausente_desde = null,
        visto_em = now(), visto_varredura = coalesce(${varreduraId}, visto_varredura),
        sincronizado_em = case when ${visivel} then now() else sincronizado_em end
      where codigo_rastreio = ${v.codigo}`;
  }
  if (existente?.ausente_no_portal) {
    await tx`update alertas set resolvido_em = now() where chave = ${`ausente:${v.codigo}`} and resolvido_em is null`;
  }
  if (formato && !existente?.formato_inesperado) {
    await registrarAlerta(tx, `formato:${v.codigo}`, "formato_inesperado", { campos: v.invalidos }, v.codigo);
  } else if (!formato && existente?.formato_inesperado) {
    await tx`update alertas set resolvido_em = now() where chave = ${`formato:${v.codigo}`} and resolvido_em is null`;
  }
  return {
    codigo: v.codigo,
    nova: !existente,
    mudou,
    visivel,
    pendente,
    regressao: false,
    statusAntes: existente?.status ?? null,
    statusDepois: t.status,
    formatoInesperado: formato,
    final: FINAIS.has(t.status ?? ""),
    criadoMs: t.criado_em?.getTime() ?? null,
    atualizadoMs: v.atualizadoMs,
    camposInvalidos: v.invalidos,
    reapareceu: existente?.ausente_no_portal ?? false,
  };
}

export interface ResultadoDetalhe {
  codigo: string;
  /** O histórico gravado é diferente do anterior. */
  mudouHistorico: boolean;
  ocorrencias: number;
  /** A entrega não existia: foi criada com bruto provisório. */
  provisoria: boolean;
  /** `atualizado_em` do detalhe menor que o guardado: o portal venceu (aplicado e alertado). */
  regressaoConfirmada: boolean;
  pendente: boolean;
  /** Chaves de alertas de fidelidade abertos nesta gravação. */
  alertas: string[];
  /** Estava marcada como ausente no portal; o detalhe 200 limpou a marca. */
  reapareceu: boolean;
  /** Ordem em que o portal mandou o histórico (o guardado é sempre cronológico). */
  ordemRecebida: OrdemRecebida;
  /** Veio fora da ordem cronológica E o histórico gravado mudou (log e contador só nesse caso). */
  reordenado: boolean;
}

/**
 * Grava o DETALHE: substitui o histórico por inteiro, na mesma transação, e recalcula
 * `historico_pendente`. Só toca as colunas tipadas e o bruto se a entrega é nova (bruto
 * provisório) ou se a regressão de `atualizado_em` foi confirmada (o portal vence).
 * Lança se o corpo não tem `codigo_rastreio` ou `ocorrencias` em lista (quem chama trata como falha).
 */
export async function gravarDetalhe(
  sql: Conexao,
  bruto: unknown,
  {
    codigoEsperado,
    regressaoEm,
    varreduraId = null,
  }: {
    codigoEsperado?: string;
    regressaoEm?: Date | null;
    /** Grava `visto_varredura` (detalhe 200 de uma candidata a ausente, depois da leitura da varredura). */
    varreduraId?: number | null;
  } = {},
): Promise<ResultadoDetalhe> {
  const obj = typeof bruto === "object" && bruto !== null ? (bruto as Record<string, unknown>) : {};
  const { ocorrencias, ...semHistorico } = obj;
  const v = validarItem(semHistorico);
  if (!v.codigo || (codigoEsperado !== undefined && v.codigo !== codigoEsperado)) {
    throw new ErroPortal("detalhe", "envelope", "detalhe sem o código de rastreio esperado");
  }
  if (v.atualizadoMs === null) throw new ErroPortal("detalhe", "envelope", "detalhe sem atualizado_em válido");
  if (!Array.isArray(ocorrencias) || ocorrencias.some((o) => !Ocorrencia.safeParse(o).success) ||
      (ocorrencias.length === 0 && v.novas.ultima_ocorrencia != null)) {
    throw new ErroPortal("detalhe", "envelope", "detalhe com histórico fora do contrato");
  }
  const codigo = v.codigo;
  const atualizadoMs = v.atualizadoMs;
  const { historico, ordem: ordemRecebida } = ordenarHistorico(ocorrencias as Ocorrencia[]);

  return sql.begin(async (tx) => {
    const existente = await lerExistente(tx, codigo);
    const alertas: string[] = [];
    let provisoria = false;
    let regressaoConfirmada = false;
    const reapareceu = existente?.ausente_no_portal ?? false;

    if (existente) {
      // O portal devolveu a entrega: avistamento, e reaparecimento se estava ausente.
      await tx`update entregas set visto_em = now(), visto_varredura = coalesce(${varreduraId}, visto_varredura)
        where codigo_rastreio = ${codigo}`;
      if (reapareceu) await limparAusencia(tx, codigo);
    }

    if (!existente) {
      // Vista primeiro pelo detalhe: bruto provisório, substituído quando a lista a devolver.
      await gravarDaLista(tx, semHistorico, null);
      provisoria = true;
    } else if (existente.atualizado_em && atualizadoMs < existente.atualizado_em.getTime()) {
      if (regressaoEm?.getTime() !== atualizadoMs) {
        return { codigo, mudouHistorico: false, ocorrencias: 0, provisoria, regressaoConfirmada, pendente: true, alertas, reapareceu, ordemRecebida, reordenado: false };
      }
      // A lista e o detalhe concordam sobre o timestamp regressivo.
      await tx`update entregas set atualizado_em = ${new Date(atualizadoMs)} where codigo_rastreio = ${codigo}`;
      await gravarDaLista(tx, semHistorico, null);
      regressaoConfirmada = true;
      const chave = `regressao:${codigo}`;
      await registrarAlerta(tx, chave, "regressao_atualizado_em", {
        guardado: existente.atualizado_em.toISOString(),
        portal: new Date(atualizadoMs).toISOString(),
      }, codigo);
      alertas.push(chave);
    }

    // Histórico anterior, para comparar (I8) e decidir se algo visível mudou.
    const anteriores = (await tx<{ bruto: unknown }[]>`select bruto from ocorrencias where codigo_rastreio = ${codigo} order by seq`)
      .map(({ bruto }) => bruto);
    const chavesAntes = anteriores.map(chaveOcorrencia);
    const chavesDepois = historico.map(chaveOcorrencia);
    const mudouHistorico = chavesAntes.length !== chavesDepois.length || chavesAntes.some((c, i) => c !== chavesDepois[i]);

    if (mudouHistorico) {
      await tx`delete from ocorrencias where codigo_rastreio = ${codigo}`;
      if (historico.length > 0) {
        const linhas = historico.map((o, seq) => {
          const x = (typeof o === "object" && o !== null ? o : {}) as Record<string, unknown>;
          const ocorrido = typeof x.ocorrido_em === "string" && !Number.isNaN(Date.parse(x.ocorrido_em)) ? new Date(x.ocorrido_em) : null;
          return {
            codigo_rastreio: codigo,
            seq,
            tipo: typeof x.tipo === "string" ? x.tipo : null,
            descricao: typeof x.descricao === "string" ? x.descricao : null,
            local: typeof x.local === "string" ? x.local : null,
            ocorrido_em: ocorrido,
            bruto: tx.json(o as never),
          };
        });
        await tx`insert into ocorrencias ${tx(linhas)}`;
      }
    }

    // Invariantes de fidelidade (grupo S). Nunca de domínio.
    const alertar = async (chave: string, tipo: string, detalhes: Record<string, unknown>) => {
      await registrarAlerta(tx, chave, tipo, detalhes, codigo);
      alertas.push(chave);
    };
    // Ordem recebida fora da cronológica: só contador (o log fica com quem chama). Nunca alerta.
    // Conta só quando o histórico gravado mudou (inclui a primeira gravação): uma releitura igual,
    // ainda fora de ordem, não é novidade.
    const reordenado = ordemRecebida !== "cronologica" && mudouHistorico;
    if (reordenado) {
      await tx`update estado_coletor set contadores = contadores || jsonb_build_object('historicos_reordenados',
        coalesce((contadores ->> 'historicos_reordenados')::bigint, 0) + 1) where id = 1`;
    }
    // I8 redefinida: só é reescrita se um evento que tínhamos (os 4 campos) SUMIU do histórico novo.
    // Inserção no meio (retroativa) e reordenação não são reescrita.
    if (mudouHistorico && anteriores.length > 0) {
      const sumiram = eventosQueSumiram(anteriores, historico);
      if (sumiram.length > 0) {
        await alertar(`historico_reescrito:${codigo}`, "historico_reescrito", {
          criterio: "evento_sumiu",
          antes: anteriores.length,
          depois: historico.length,
          sumiram: sumiram.slice(0, 5).map((k) => truncar(k, 200)),
        }); // I8
      }
    }
    const resolvidos: string[] = [];
    const primeira = historico[0];
    if (primeira && (primeira.tipo !== "entrega_registrada" || (v.criadoMs !== null && Date.parse(primeira.ocorrido_em) !== v.criadoMs))) {
      await alertar(`historico_inicio:${codigo}`, "historico_inicio", { tipo: truncar(String(primeira.tipo), 60) }); // I7
    } else if (primeira) {
      resolvidos.push(`historico_inicio:${codigo}`);
    }
    // `historico_ordem` deixou de ser alerta (a ordem é nossa); uma `ultima_ocorrencia` da lista que
    // não está no histórico continua marcando o histórico como pendente (pendenteDe).
    resolvidos.push(`historico_ordem:${codigo}`);
    if (resolvidos.length > 0) {
      await tx`update alertas set resolvido_em = now() where chave = any(${tx.array(resolvidos)}) and resolvido_em is null`;
    }

    // historico_ate = atualizado_em DO DETALHE; pendente compara com o que a lista guardou.
    const historicoAte = new Date(atualizadoMs);
    const [atual] = await tx<{ atualizado_em: Date | null; ultima_ocorrencia: unknown; historico_pendente: boolean }[]>`
      select atualizado_em, ultima_ocorrencia, historico_pendente from entregas where codigo_rastreio = ${codigo}`;
    const t = { ...pegarTipadas(undefined), atualizado_em: atual!.atualizado_em, ultima_ocorrencia: atual!.ultima_ocorrencia };
    const pendente = pendenteDe(t, historicoAte, historico);
    const visivel = mudouHistorico || pendente !== atual!.historico_pendente || provisoria || regressaoConfirmada;
    await tx`
      update entregas set historico_ate = ${historicoAte}, historico_sincronizado_em = now(),
        historico_pendente = ${pendente},
        sincronizado_em = case when ${visivel} then now() else sincronizado_em end
      where codigo_rastreio = ${codigo}`;
    return { codigo, mudouHistorico, ocorrencias: historico.length, provisoria, regressaoConfirmada, pendente, alertas, reapareceu, ordemRecebida, reordenado };
  });
}

/**
 * Ausência (etapa 9), decidida pelo ESTADO e não pelo motivo do item da fila: marca só se a entrega
 * é candidata da varredura em curso, isto é, a leitura terminou completa (`varredura_etapa =
 * 'candidatas'`) e a entrega não foi vista desde o início dela (`visto_em < varredura_iniciada_em`,
 * as duas no relógio do banco). Quem chama já garantiu o 404 `nao_encontrado` da aplicação.
 * Devolve `true` se marcou (e abriu o alerta `ausente:<código>`).
 */
export async function marcarAusenteSeCandidata(sql: Conexao, codigo: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [l] = await tx<{ status: string | null; varredura_id: number }[]>`
      update entregas e set ausente_no_portal = true, ausente_desde = now(), sincronizado_em = now()
      from estado_coletor s
      where s.id = 1 and s.varredura_etapa = 'candidatas' and e.codigo_rastreio = ${codigo}
        and not e.ausente_no_portal and e.visto_em < s.varredura_iniciada_em
      returning e.status, s.varredura_id`;
    if (!l) return false;
    await registrarAlerta(tx, `ausente:${codigo}`, "ausente_no_portal", { status: l.status, varredura: l.varredura_id }, codigo);
    return true;
  });
}
