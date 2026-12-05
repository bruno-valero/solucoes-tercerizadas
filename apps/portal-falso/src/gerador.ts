/**
 * Geração de entregas: as reais das amostras (com histórico reconstituído quando a amostra só
 * trouxe a última ocorrência) e entregas sintéticas que imitam as amostras. Tudo determinístico
 * a partir da semente do `Rng`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EntregaResumo } from "@rotacerta/contratos";
import { COM_ARTIGO, DESTINOS, ORIGENS, SOBRENOMES, SUFIXOS, TIPOS_NEGOCIO } from "./catalogo.ts";
import { DIA_MS, formatarData, formatarDataHora, interpretarDataHora, somarDias } from "./datas.ts";
import { aplicarOcorrencia, DESCRICAO_POR_TIPO, localDaOcorrencia, type Ocorrencia, type Registro } from "./modelo.ts";
import { Rng } from "./rng.ts";

export interface ContextoGeracao {
  rng: Rng;
  /** Entrega o próximo número de ordem (usado para desempates estáveis). */
  proximaSeq(): number;
  /** Segundos (desde a época) já usados como `criado_em`: garante ordenações sem empate. */
  segundosUsados: Set<number>;
  /** Intervalo entre ocorrências, em ms: sorteado em [min, max]. */
  intervaloMs: readonly [number, number];
  /** `true` = parte das entregas nasce em grupos que empatam em `criado_em` e `atualizado_em`. */
  empates?: boolean;
}

/** Chance de uma chegada ser um grupo de empate, e o tamanho do grupo (modo `instavel`). */
const CHANCE_GRUPO = 0.3;
const TAMANHO_GRUPO: readonly [number, number] = [2, 5];

const dinheiro = (x: number) => Math.round(x * 100) / 100;

export function sortearIntervalo(ctx: ContextoGeracao): number {
  const [min, max] = ctx.intervaloMs;
  return Math.floor(ctx.rng.real(min, max) / 1000) * 1000;
}

/** Reserva o primeiro segundo livre a partir de `ms` (devolve o instante em ms, múltiplo de 1000). */
export function reservarSegundo(ctx: ContextoGeracao, ms: number): number {
  let s = Math.floor(ms / 1000);
  while (ctx.segundosUsados.has(s)) s++;
  ctx.segundosUsados.add(s);
  return s * 1000;
}

/**
 * Sorteia as ocorrências que ainda vão acontecer depois de `entrega_registrada`.
 * Proporções do painel real: ~4% canceladas, ~7% devolvidas (via atraso ou avaria), o resto entregue,
 * com algumas `nova_tentativa` antes da entrega.
 */
export function gerarPlano(rng: Rng): string[] {
  const u = rng.proximo();
  if (u < 0.044) return ["cancelamento"];
  if (u < 0.115) {
    return ["coleta_realizada", "saida_filial", rng.chance(0.8) ? "atraso_transferencia" : "avaria", "devolucao"];
  }
  const k = rng.chance(0.08) ? (rng.chance(0.25) ? 2 : 1) : 0;
  return [
    "coleta_realizada",
    "saida_filial",
    "saiu_para_entrega",
    ...Array.from({ length: k }, () => "nova_tentativa"),
    "entrega_realizada",
  ];
}

function nomeDestinatario(rng: Rng): string {
  const tipo = rng.escolher(TIPOS_NEGOCIO);
  const nome = rng.chance(0.15) ? rng.escolher(COM_ARTIGO) : rng.escolher(SOBRENOMES);
  return `${tipo} ${nome} ${rng.escolher(SUFIXOS)}`;
}

/** Cria uma entrega recém-registrada em `criadoMs`, com o plano sorteado e o primeiro passo agendado. */
export function novaEntrega(ctx: ContextoGeracao, criadoMs: number): Registro {
  const { rng } = ctx;
  const origem = rng.escolher(ORIGENS);
  const destino = rng.escolher(DESTINOS);
  const valor = dinheiro(rng.real(700, 60000));
  const registro: Registro = {
    seq: ctx.proximaSeq(),
    seqAtualizacao: 0,
    codigo_rastreio: "RC" + rng.texto(10),
    nota_fiscal: String(rng.inteiro(20000, 999999)),
    pedido_cliente: "PED-" + rng.inteiro(100000, 999999),
    destinatario: { nome: nomeDestinatario(rng), cidade: destino.cidade, uf: destino.uf },
    origem: { cidade: origem.cidade, uf: origem.uf },
    peso_kg: dinheiro(rng.chance(0.3) ? rng.real(9, 100) : rng.real(80, 800)),
    volumes: rng.inteiro(1, 30),
    valor_mercadoria: valor,
    valor_frete: dinheiro(350 + valor * 0.03 * rng.real(0.85, 1.15)),
    status: "aguardando_coleta",
    previsao_entrega: somarDias(formatarData(criadoMs), rng.inteiro(2, 6)),
    entregue_em: null,
    criado_em: formatarDataHora(criadoMs),
    atualizado_em: formatarDataHora(criadoMs),
    ocorrencias: [],
    criadoMs: Math.floor(criadoMs / 1000) * 1000,
    atualizadoMs: Math.floor(criadoMs / 1000) * 1000,
    plano: gerarPlano(rng),
    proximaEm: null,
  };
  aplicarOcorrencia(registro, "entrega_registrada", criadoMs, ctx.proximaSeq());
  registro.proximaEm = registro.criadoMs + sortearIntervalo(ctx);
  return registro;
}

/**
 * Cria `tamanho` entregas com o MESMO `criado_em` e o mesmo plano, no mesmo ritmo: seguem juntas, e
 * por isso empatam também em `atualizado_em` (a I4 amarra os dois às ocorrências). Só os dados
 * pessoais (código, nota, destinatário...) diferem. Cada membro vira uma entrega independente: uma
 * mutação em um deles quebra o empate.
 */
export function novoGrupo(ctx: ContextoGeracao, criadoMs: number, tamanho: number): Registro[] {
  const modelo = novaEntrega(ctx, criadoMs);
  const intervalos = modelo.plano.map(() => sortearIntervalo(ctx));
  const grupo: Registro[] = [modelo];
  for (let i = 1; i < tamanho; i++) {
    const outro = novaEntrega(ctx, criadoMs);
    outro.plano = [...modelo.plano];
    grupo.push(outro);
  }
  for (const r of grupo) {
    r.intervalos = intervalos;
    r.proximaEm = r.criadoMs + (intervalos[0] ?? 0);
    // O status inicial e a previsão também são iguais, para o grupo parecer um lote só.
    r.previsao_entrega = modelo.previsao_entrega;
  }
  return grupo;
}

/** Quantas entregas nascem agora: 1 ou, no modo `instavel`, às vezes um grupo de empate. */
export function sortearTamanhoDaChegada(ctx: ContextoGeracao): number {
  if (!ctx.empates || !ctx.rng.chance(CHANCE_GRUPO)) return 1;
  return ctx.rng.inteiro(TAMANHO_GRUPO[0], TAMANHO_GRUPO[1]);
}

/** Cria a(s) entrega(s) de uma chegada em `criadoMs` (a mesma reserva de segundo para o grupo todo). */
export function novasEntregas(ctx: ContextoGeracao, criadoMs: number, tamanho: number): Registro[] {
  return tamanho > 1 ? novoGrupo(ctx, criadoMs, tamanho) : [novaEntrega(ctx, criadoMs)];
}

/** Executa o próximo passo do plano, no horário agendado. */
export function darPasso(ctx: ContextoGeracao, r: Registro): void {
  const tipo = r.plano.shift();
  if (tipo === undefined || r.proximaEm === null) return;
  const ms = r.proximaEm;
  aplicarOcorrencia(r, tipo, ms, ctx.proximaSeq());
  // Grupo de empate: o intervalo vem da lista compartilhada (o índice é o número de ocorrências já feitas).
  const intervalo = r.intervalos?.[r.ocorrencias.length - 1] ?? sortearIntervalo(ctx);
  r.proximaEm = r.plano.length > 0 ? ms + intervalo : null;
}

/** Executa todos os passos agendados até `ateMs` (inclusive). */
export function avancarHistorico(ctx: ContextoGeracao, r: Registro, ateMs: number): void {
  while (r.proximaEm !== null && r.proximaEm <= ateMs) darPasso(ctx, r);
}

export interface OpcoesHistorico {
  total: number;
  agoraMs: number;
  dias: number;
}

/**
 * Gera `total` entregas espalhadas pelos últimos `dias` dias, já com o histórico vivido até `agoraMs`.
 * 20% caem no último dia e 10% no anterior (o portal real tinha esse pico); o resto se distribui
 * por igual. As mais recentes ainda estão em andamento. Com `ctx.empates`, parte delas nasce em
 * grupos de empate (o total de entregas continua o pedido).
 */
export function gerarHistorico(ctx: ContextoGeracao, { total, agoraMs, dias }: OpcoesHistorico): Registro[] {
  const { rng } = ctx;
  const fim = agoraMs - 60_000;
  const instantes: number[] = [];
  for (let i = 0; i < total; i++) {
    const u = rng.proximo();
    let t: number;
    if (u < 0.2) t = fim - rng.real(0, DIA_MS);
    else if (u < 0.3) t = fim - rng.real(DIA_MS, 2 * DIA_MS);
    else t = fim - rng.real(2 * DIA_MS, dias * DIA_MS);
    instantes.push(t);
  }
  instantes.sort((a, b) => a - b);
  const registros: Registro[] = [];
  for (let i = 0; i < instantes.length; ) {
    const tamanho = Math.min(sortearTamanhoDaChegada(ctx), instantes.length - i);
    const t = instantes[i] as number;
    i += tamanho;
    for (const r of novasEntregas(ctx, reservarSegundo(ctx, t), tamanho)) {
      avancarHistorico(ctx, r, agoraMs);
      registros.push(r);
    }
  }
  return registros;
}

// ---------------------------------------------------------------------------
// Amostras reais
// ---------------------------------------------------------------------------

export type Amostra = ReturnType<typeof EntregaResumo.parse> & { ocorrencias?: Ocorrencia[] };

/**
 * Lê as entregas das respostas reais em `amostras-api/` (lista e detalhe, inclusive `validacao/`).
 * Para cada código, prefere o detalhe (tem histórico); entre listas, a mais recente.
 */
export function carregarAmostras(diretorio: string): Amostra[] {
  const arquivos: string[] = [];
  for (const sub of ["", "validacao"]) {
    try {
      for (const nome of readdirSync(join(diretorio, sub))) {
        if (nome.endsWith(".json") && nome !== "conclusoes.json") arquivos.push(join(diretorio, sub, nome));
      }
    } catch {
      /* pasta ausente: sem amostras */
    }
  }
  const porCodigo = new Map<string, Amostra>();
  for (const arquivo of arquivos) {
    let corpo: unknown;
    try {
      corpo = (JSON.parse(readFileSync(arquivo, "utf8")) as { corpo?: unknown }).corpo;
    } catch {
      continue;
    }
    const candidatos: unknown[] =
      corpo && typeof corpo === "object" && Array.isArray((corpo as { itens?: unknown }).itens)
        ? (corpo as { itens: unknown[] }).itens
        : [corpo];
    for (const c of candidatos) {
      const parsed = EntregaResumo.safeParse(c);
      if (!parsed.success) continue;
      const amostra: Amostra = parsed.data;
      const ocorrencias = (c as { ocorrencias?: unknown }).ocorrencias;
      if (Array.isArray(ocorrencias)) amostra.ocorrencias = ocorrencias as Ocorrencia[];
      const atual = porCodigo.get(amostra.codigo_rastreio);
      const melhor =
        !atual ||
        (amostra.ocorrencias && !atual.ocorrencias) ||
        (!!amostra.ocorrencias === !!atual.ocorrencias && amostra.atualizado_em > atual.atualizado_em);
      if (melhor) porCodigo.set(amostra.codigo_rastreio, amostra);
    }
  }
  return [...porCodigo.values()];
}

/** Caminho percorrido até cada tipo de ocorrência (para reconstituir históricos incompletos). */
const CAMINHO_ATE: Record<string, string[]> = {
  entrega_registrada: ["entrega_registrada"],
  coleta_realizada: ["entrega_registrada", "coleta_realizada"],
  saida_filial: ["entrega_registrada", "coleta_realizada", "saida_filial"],
  saiu_para_entrega: ["entrega_registrada", "coleta_realizada", "saida_filial", "saiu_para_entrega"],
  nova_tentativa: ["entrega_registrada", "coleta_realizada", "saida_filial", "saiu_para_entrega", "nova_tentativa"],
  entrega_realizada: ["entrega_registrada", "coleta_realizada", "saida_filial", "saiu_para_entrega", "entrega_realizada"],
  atraso_transferencia: ["entrega_registrada", "coleta_realizada", "saida_filial", "atraso_transferencia"],
  avaria: ["entrega_registrada", "coleta_realizada", "saida_filial", "avaria"],
  devolucao: ["entrega_registrada", "coleta_realizada", "saida_filial", "atraso_transferencia", "devolucao"],
  cancelamento: ["entrega_registrada", "cancelamento"],
};

/** O que ainda falta acontecer depois de cada tipo de ocorrência. */
const RESTANTE_APOS: Record<string, string[]> = {
  coleta_realizada: ["saida_filial", "saiu_para_entrega", "entrega_realizada"],
  saida_filial: ["saiu_para_entrega", "entrega_realizada"],
  saiu_para_entrega: ["entrega_realizada"],
  nova_tentativa: ["entrega_realizada"],
  atraso_transferencia: ["devolucao"],
  avaria: ["devolucao"],
};

/**
 * Converte uma entrega real em `Registro`. Se a amostra não tem histórico, reconstitui um coerente
 * com a máquina de estados, espaçado de modo uniforme entre `criado_em` e a última ocorrência real
 * (que é preservada). Entregas ainda em andamento ganham o restante do plano a partir de `agoraMs`.
 */
export function registroDeAmostra(ctx: ContextoGeracao, a: Amostra, agoraMs: number): Registro {
  const criadoMs = interpretarDataHora(a.criado_em) as number;
  const ultima = a.ultima_ocorrencia;
  let ocorrencias: Ocorrencia[];
  if (a.ocorrencias && a.ocorrencias.length > 0) {
    ocorrencias = a.ocorrencias.map((o) => ({ ...o }));
  } else if (ultima) {
    const caminho = CAMINHO_ATE[ultima.tipo] ?? ["entrega_registrada", ultima.tipo];
    const fimMs = interpretarDataHora(ultima.ocorrido_em) as number;
    const n = caminho.length;
    ocorrencias = caminho.map((tipo, i) => {
      if (i === n - 1) return { ...ultima };
      const ms = criadoMs + Math.floor(((fimMs - criadoMs) * i) / (n - 1) / 1000) * 1000;
      return {
        tipo,
        descricao: DESCRICAO_POR_TIPO[tipo] ?? tipo,
        local: localDaOcorrencia(tipo, a),
        ocorrido_em: formatarDataHora(ms),
      };
    });
  } else {
    ocorrencias = [];
  }
  const tipoFinal = ocorrencias[ocorrencias.length - 1]?.tipo ?? "";
  const restante = tipoFinal === "entrega_registrada" ? gerarPlano(ctx.rng) : [...(RESTANTE_APOS[tipoFinal] ?? [])];
  ctx.segundosUsados.add(Math.floor(criadoMs / 1000));
  return {
    seq: ctx.proximaSeq(),
    seqAtualizacao: ctx.proximaSeq(),
    codigo_rastreio: a.codigo_rastreio,
    nota_fiscal: a.nota_fiscal,
    pedido_cliente: a.pedido_cliente,
    destinatario: { ...a.destinatario },
    origem: { ...a.origem },
    peso_kg: a.peso_kg,
    volumes: a.volumes,
    valor_mercadoria: a.valor_mercadoria,
    valor_frete: a.valor_frete,
    status: a.status,
    previsao_entrega: a.previsao_entrega,
    entregue_em: a.entregue_em,
    criado_em: a.criado_em,
    atualizado_em: a.atualizado_em,
    ocorrencias,
    criadoMs,
    atualizadoMs: interpretarDataHora(a.atualizado_em) as number,
    plano: restante,
    proximaEm: restante.length > 0 ? agoraMs + Math.floor(ctx.rng.real(0, ctx.intervaloMs[1]) / 1000) * 1000 + 1000 : null,
  };
}
