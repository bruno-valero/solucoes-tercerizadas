/**
 * SÓ PARA DESENVOLVIMENTO E TESTES. Em produção o coletor é o ÚNICO escritor do banco; este
 * script grava direto nas tabelas para a API e a interface terem o que mostrar sem o coletor.
 *
 * O que faz:
 * - gera ~2.000 entregas com histórico usando o gerador do portal falso, in-process (sem rede,
 *   sem portal real), e as grava como o coletor gravaria: colunas tipadas, `bruto` na forma da
 *   LISTA (sem `ocorrencias`), `hash_lista` com `hashEntregaLista` e `ocorrencias` com `seq`;
 * - acrescenta casos de borda: histórico pendente, formato inesperado, ausente no portal, status
 *   desconhecido, campo novo no bruto, alertas, saúde das rotas e estado do coletor;
 * - com `--mutar`, depois de semear, altera entregas em laço (e simula o coletor atendendo a fila
 *   de detalhes) para a interface mostrar a atualização automática.
 *
 * Uso:
 *   DATABASE_URL=... node apps/api/scripts/semear.ts [--total 1940] [--semente 1]
 *                                                   [--mutar] [--sem-semear] [--intervalo 4] [--forcar]
 *                                                   [--aviso-portal mudanca|descontinuacao]
 *
 * Apaga entregas, ocorrências, fila e alertas antes de semear. Por segurança, recusa um banco cujo
 * `estado_coletor` aponta para um portal de verdade (use `--forcar` para ignorar).
 */
import { randomInt } from "node:crypto";
import { parseArgs } from "node:util";
import { criarConexao, type Conexao } from "@rotacerta/banco";
import { hashEntregaLista } from "@rotacerta/contratos";
import { criarPortalFalso } from "../../portal-falso/src/index.ts";

/** Marca em `estado_coletor.portal_url`: o coletor real recusa misturar bases, então não adota este banco. */
export const MARCA_SEMENTE = "semear.ts://dados-de-desenvolvimento";

type Json = Record<string, unknown>;

const log = (mensagem: string) => console.log(`[semear] ${new Date().toISOString()} ${mensagem}`);

/** Insere em lotes com o helper de múltiplas linhas do postgres.js. */
async function inserir(sql: Conexao, tabela: string, linhas: Json[], colunas: string[], lote = 500): Promise<void> {
  for (let i = 0; i < linhas.length; i += lote) {
    const parte = linhas.slice(i, i + lote);
    await sql`insert into ${sql(tabela)} ${sql(parte as never, ...colunas)}`;
  }
}

const json = (sql: Conexao, valor: unknown) => sql.json(valor as never);

/** Linha de `entregas` a partir da entrega no formato do DETALHE do portal (com `ocorrencias`). */
function linhaEntrega(sql: Conexao, detalhe: Json, agora: Date): { linha: Json; ocorrencias: Json[] } {
  const { ocorrencias, ...bruto } = detalhe as Json & { ocorrencias: Json[] };
  const dest = bruto.destinatario as Json;
  const origem = bruto.origem as Json;
  const codigo = bruto.codigo_rastreio as string;
  const linha: Json = {
    codigo_rastreio: codigo,
    nota_fiscal: bruto.nota_fiscal,
    pedido_cliente: bruto.pedido_cliente,
    destinatario_nome: dest.nome,
    destinatario_cidade: dest.cidade,
    destinatario_uf: dest.uf,
    origem_cidade: origem.cidade,
    origem_uf: origem.uf,
    peso_kg: bruto.peso_kg,
    volumes: bruto.volumes,
    valor_mercadoria: bruto.valor_mercadoria,
    valor_frete: bruto.valor_frete,
    status: bruto.status,
    previsao_entrega: bruto.previsao_entrega,
    entregue_em: bruto.entregue_em,
    criado_em: bruto.criado_em,
    atualizado_em: bruto.atualizado_em,
    ultima_ocorrencia: json(sql, bruto.ultima_ocorrencia),
    bruto: json(sql, bruto),
    hash_lista: hashEntregaLista(bruto),
    visto_em: agora,
    visto_varredura: 1,
    sincronizado_em: agora,
    historico_ate: bruto.atualizado_em,
    historico_sincronizado_em: agora,
    historico_pendente: false,
    formato_inesperado: false,
    ausente_no_portal: false,
  };
  const linhasOcorrencias = ocorrencias.map((o, seq) => ({
    codigo_rastreio: codigo,
    seq,
    tipo: o.tipo,
    descricao: o.descricao,
    local: o.local,
    ocorrido_em: o.ocorrido_em,
    bruto: json(sql, o),
  }));
  return { linha, ocorrencias: linhasOcorrencias };
}

const COLUNAS_ENTREGA = [
  "codigo_rastreio", "nota_fiscal", "pedido_cliente", "destinatario_nome", "destinatario_cidade", "destinatario_uf",
  "origem_cidade", "origem_uf", "peso_kg", "volumes", "valor_mercadoria", "valor_frete", "status", "previsao_entrega",
  "entregue_em", "criado_em", "atualizado_em", "ultima_ocorrencia", "bruto", "hash_lista", "visto_em", "visto_varredura",
  "sincronizado_em", "historico_ate", "historico_sincronizado_em", "historico_pendente", "formato_inesperado",
  "ausente_no_portal",
];
const COLUNAS_OCORRENCIA = ["codigo_rastreio", "seq", "tipo", "descricao", "local", "ocorrido_em", "bruto"];

export interface OpcoesSemente {
  total?: number;
  semente?: number;
  forcar?: boolean;
  /** Cria um alerta aberto do portal, para ver a faixa de aviso na interface. */
  avisoPortal?: "mudanca" | "descontinuacao";
}

/** Semeia o banco. Devolve quantas entregas gravou e os códigos dos casos de borda. */
export async function semear(sql: Conexao, opcoes: OpcoesSemente = {}) {
  if ((opcoes.total ?? 1940) < 200) throw new Error("--total precisa ser pelo menos 200 (os casos de borda usam posições fixas)");
  const [estado] = await sql<{ portal_url: string | null }[]>`select portal_url from estado_coletor where id = 1`;
  const url = estado?.portal_url;
  if (url && !url.startsWith("semear.ts://") && !opcoes.forcar) {
    throw new Error(`o banco tem dados de um portal (${url}); use --forcar se for mesmo para apagar tudo`);
  }

  // Gerador do portal falso, in-process: nada de rede para fora; amostras reais desligadas
  // (os dados de desenvolvimento são 100% sintéticos). Relógio automático = datas até "agora".
  const portal = await criarPortalFalso({
    semente: opcoes.semente ?? 1,
    totalGeradas: opcoes.total ?? 1940,
    diretorioAmostras: null,
    diretorioBundle: null,
    entregasPorHora: 0,
    relogio: { modo: "automatico" },
  });
  const todas = portal.controle.entregas() as Json[];
  await portal.fechar();
  todas.sort((a, b) => String(b.criado_em).localeCompare(String(a.criado_em)) || String(a.codigo_rastreio).localeCompare(String(b.codigo_rastreio)));

  const agora = new Date();
  const linhas: Json[] = [];
  const ocorrencias: Json[] = [];
  for (const d of todas) {
    const r = linhaEntrega(sql, d, agora);
    linhas.push(r.linha);
    ocorrencias.push(...r.ocorrencias);
  }

  // ---- Casos de borda (entre as mais recentes, para aparecerem logo na primeira página) ----
  const codigos = (indices: number[]) => indices.map((i) => linhas[i]!.codigo_rastreio as string);
  const ocorrenciasDe = (codigo: string) => ocorrencias.filter((o) => o.codigo_rastreio === codigo);
  const IND = {
    pendente: [1, 2, 3, 60, 61, 62, 63, 64, 65],
    pendenteNaFila: [1, 2, 3],
    valorFrete: 4,
    semAtualizadoEm: 5,
    previsaoTexto: 6,
    ausentes: [7, 8, 120],
    desconhecido: [9, 10],
    campoNovo: 11,
    regressao: 12,
  };

  // Histórico pendente: a lista já mostra a última ocorrência, o histórico guardado ainda não.
  for (const i of IND.pendente) {
    const ocs = ocorrenciasDe(linhas[i]!.codigo_rastreio as string);
    const ultima = ocs[ocs.length - 1]!;
    if ((ultima.seq as number) > 0) ocorrencias.splice(ocorrencias.indexOf(ultima), 1);
    Object.assign(linhas[i]!, { historico_pendente: true, historico_ate: null, historico_sincronizado_em: null });
  }

  // Formato inesperado: o bruto guarda o que o portal mandou; a coluna tipada que falhou fica nula.
  const quebrar = (i: number, campo: string, valorBruto: unknown, colunas: Json) => {
    const l = linhas[i]!;
    const bruto = { ...(todas[i] as Json) };
    delete bruto.ocorrencias;
    bruto[campo] = valorBruto;
    if (valorBruto === undefined) delete bruto[campo];
    Object.assign(l, colunas, {
      bruto: json(sql, bruto),
      hash_lista: hashEntregaLista(bruto),
      formato_inesperado: true,
      campos_invalidos: sql.array([campo], 1009),
    });
  };
  quebrar(IND.valorFrete, "valor_frete", "R$ 1.234,50", { valor_frete: null });
  quebrar(IND.semAtualizadoEm, "atualizado_em", undefined, { atualizado_em: null, historico_ate: null });
  quebrar(IND.previsaoTexto, "previsao_entrega", "05/12/2026", { previsao_entrega: null });

  // Campo novo no portal: fica só no bruto (e não muda o hash).
  {
    const l = linhas[IND.campoNovo]!;
    const bruto: Json = { ...(todas[IND.campoNovo] as Json), prioridade_cliente: "alta" };
    delete bruto.ocorrencias;
    Object.assign(l, { bruto: json(sql, bruto), hash_lista: hashEntregaLista(bruto) });
  }

  // Ausentes no portal (somem da lista por padrão).
  for (const i of IND.ausentes) {
    Object.assign(linhas[i]!, { ausente_no_portal: true, ausente_desde: new Date(agora.getTime() - 3_600_000) });
  }

  // Status que a interface não conhece: gravado literalmente, com uma ocorrência de tipo novo.
  for (const i of IND.desconhecido) {
    const l = linhas[i]!;
    const quando = new Date(agora.getTime() - 20 * 60_000);
    const ocorrencia = {
      tipo: "retencao_fiscal",
      descricao: "Carga retida para conferência fiscal",
      local: `Posto fiscal ${l.destinatario_cidade as string}/${l.destinatario_uf as string}`,
      ocorrido_em: quando.toISOString(),
    };
    const bruto: Json = { ...(todas[i] as Json), status: "retida_fiscalizacao", atualizado_em: quando.toISOString(), ultima_ocorrencia: ocorrencia, entregue_em: null };
    delete bruto.ocorrencias;
    const existentes = ocorrenciasDe(l.codigo_rastreio as string);
    ocorrencias.push({
      codigo_rastreio: l.codigo_rastreio,
      seq: existentes.length,
      ...ocorrencia,
      bruto: json(sql, ocorrencia),
    });
    Object.assign(l, {
      status: "retida_fiscalizacao",
      entregue_em: null,
      atualizado_em: quando,
      ultima_ocorrencia: json(sql, ocorrencia),
      bruto: json(sql, bruto),
      hash_lista: hashEntregaLista(bruto),
      historico_ate: quando,
    });
  }

  // As colunas de linhas diferentes precisam coincidir no insert em lote.
  for (const l of linhas) {
    l.campos_invalidos ??= sql.array([], 1009);
    l.ausente_desde ??= null;
  }
  const colunas = [...COLUNAS_ENTREGA, "campos_invalidos", "ausente_desde"];

  await sql.begin(async (tx) => {
    await tx`truncate entregas, fila_detalhes, alertas restart identity cascade`;
    await inserir(tx as unknown as Conexao, "entregas", linhas, colunas, 200);
    await inserir(tx as unknown as Conexao, "ocorrencias", ocorrencias, COLUNAS_OCORRENCIA, 1000);

    // Fila: o que o coletor teria pendente.
    const fila: Json[] = [];
    for (const c of codigos(IND.pendenteNaFila)) fila.push({ codigo_rastreio: c, prioridade: 1, ordem: 0, motivo: "incremental" });
    // Entregas antigas (fim da lista) que a carga inicial teria deixado na fila.
    let k = 0;
    for (const [prioridade, quantas] of [[2, 12], [3, 8], [4, 2]] as const) {
      for (let n = 0; n < quantas; n++, k++) {
        const l = linhas[linhas.length - 1 - k]!;
        fila.push({ codigo_rastreio: l.codigo_rastreio, prioridade, ordem: -k, motivo: prioridade === 4 ? "reconciliacao" : "carga_inicial" });
      }
    }
    for (const n of [0, 1]) {
      const l = linhas[linhas.length - 1 - k - n]!;
      fila.push({ codigo_rastreio: l.codigo_rastreio, prioridade: 2, ordem: -k, motivo: "carga_inicial", estado: "esgotada", tentativas: 6, ultimo_erro: "tempo esgotado ao buscar o detalhe" });
    }
    for (const f of fila) f.estado ??= "pendente";
    for (const f of fila) { f.tentativas ??= 0; f.ultimo_erro ??= null; }
    await inserir(tx as unknown as Conexao, "fila_detalhes", fila, ["codigo_rastreio", "prioridade", "ordem", "motivo", "estado", "tentativas", "ultimo_erro"]);

    // Alertas.
    const cFormato = linhas[IND.valorFrete]!.codigo_rastreio as string;
    const cRegressao = linhas[IND.regressao]!.codigo_rastreio as string;
    await tx`insert into alertas (chave, tipo, codigo_rastreio, detalhes, contagem, primeiro_em, ultimo_em, resolvido_em) values
      ('contagem_divergente', 'contagem_divergente', null, ${json(sql, { status: "entregue", painel_a_mais: 1 })}, 3, now() - interval '2 hours', now() - interval '3 minutes', null),
      (${"formato_inesperado:" + cFormato}, 'formato_inesperado', ${cFormato}, ${json(sql, { campos: ["valor_frete"] })}, 1, now() - interval '1 hour', now() - interval '1 hour', null),
      (${"regressao:" + cRegressao}, 'regressao_atualizado_em', ${cRegressao}, ${json(sql, { anterior: "2026-12-04T10:00:00-03:00", recebido: "2026-12-04T09:00:00-03:00" })}, 2, now() - interval '5 hours', now() - interval '40 minutes', null),
      ('historico_encolhido:antigo', 'historico_encolhido', ${cRegressao}, '{}', 1, now() - interval '1 day', now() - interval '1 day', now() - interval '20 hours')`;

    if (opcoes.avisoPortal === "mudanca") {
      await tx`insert into alertas (chave, tipo, detalhes) values ('mudanca_no_portal:lista', 'mudanca_no_portal',
        ${json(sql, { rota: "lista", status: 200, codigo: "campo_removido", evidencia: "a lista deixou de trazer ultima_ocorrencia em todos os itens", desde: new Date(agora.getTime() - 25 * 60_000).toISOString() })})`;
    } else if (opcoes.avisoPortal === "descontinuacao") {
      await tx`insert into alertas (chave, tipo, detalhes) values ('portal_descontinuacao:lista', 'portal_descontinuacao',
        ${json(sql, { rota: "lista", sunset: "Wed, 31 Dec 2026 23:59:59 GMT" })})`;
    }

    // Saúde das rotas e estado do coletor.
    await tx`update saude_rotas set estado = 'ok', ultimo_sucesso_em = now() - interval '5 seconds', latencia_ms = 180, falhas_consecutivas = 0, desde = now() - interval '2 hours'`;
    await tx`update saude_rotas set estado = 'lenta', latencia_ms = 4200, ultimo_erro = null where rota = 'lista'`;
    await tx`update saude_rotas set estado = 'limitada', falhas_consecutivas = 2, ultima_falha_em = now() - interval '20 seconds', ultimo_erro = '429 Too Many Requests (aguardando 3 s)', latencia_ms = 90 where rota = 'detalhe'`;
    await tx`update saude_rotas set estado = 'desconhecido', ultimo_sucesso_em = null, latencia_ms = null where rota = 'painel'`;

    const porStatus: Record<string, number> = {};
    for (const l of linhas) if (!l.ausente_no_portal && l.status) porStatus[l.status as string] = (porStatus[l.status as string] ?? 0) + 1;
    const painel = { ...porStatus, entregue: (porStatus.entregue ?? 0) + 1 };
    delete (painel as Record<string, number>).retida_fiscalizacao;
    await tx`update estado_coletor set
        portal_url = ${MARCA_SEMENTE}, portal_login = 'desenvolvimento',
        modo = 'operando', motivo_modo = 'dados de desenvolvimento (apps/api/scripts/semear.ts)',
        fase_a_concluida = true, fase_a_offset = ${linhas.length}, fase_a_total_inicial = ${linhas.length},
        fase_a_iniciada_em = now() - interval '3 hours', marca_incremental = now() - interval '4 seconds', ultimo_ciclo_em = now() - interval '4 seconds',
        varredura_id = 1, varredura_offset = ${linhas.length}, varredura_iniciada_em = now() - interval '3 hours', ultima_reconciliacao_em = now() - interval '30 minutes',
        varredura_etapa = null, varredura_total_inicial = ${linhas.length},
        ultima_reconciliacao_resumo = ${json(sql, { entregas: linhas.length, divergencias: 3, candidatas: 2, ausentes_marcadas: 1, painel_confere: false, duracao_s: 42 })},
        conta_estado = ${json(sql, { nome_empresa: "Empresa de Desenvolvimento Ltda", login: "desenvolvimento", liberado: true, encerrado: false, fim_em: "2026-12-08T07:00:00-03:00" })},
        painel_por_status = ${json(sql, painel)}, contagem_divergente_ciclos = 2,
        contadores = ${json(sql, { requisicoes: 1234, logins: 1, renovacoes: 7, erros_429: 3, erros_5xx: 1 })},
        atualizado_em = now()
      where id = 1`;
    await tx`update atividade_interface set reconciliar_pedido_em = null where id = 1`;
  });

  return {
    entregas: linhas.length,
    ocorrencias: ocorrencias.length,
    casos: {
      historico_pendente: codigos(IND.pendente),
      formato_inesperado: codigos([IND.valorFrete, IND.semAtualizadoEm, IND.previsaoTexto]),
      ausentes: codigos(IND.ausentes),
      status_desconhecido: codigos(IND.desconhecido),
      campo_novo: codigos([IND.campoNovo]),
    },
  };
}

// ---------------------------------------------------------------------------
// --mutar: o "portal" muda e o "coletor" grava, em laço
// ---------------------------------------------------------------------------

/** Próximo passo da máquina de estados (docs/modelo/estados.md) para entregas em andamento. */
const PROXIMO: Record<string, { tipo: string; status: string; descricao: string; naOrigem: boolean }> = {
  aguardando_coleta: { tipo: "coleta_realizada", status: "coletada", descricao: "Coleta realizada no remetente", naOrigem: true },
  coletada: { tipo: "saida_filial", status: "em_transferencia", descricao: "Objeto em transferência para a unidade de destino", naOrigem: true },
  em_transferencia: { tipo: "saiu_para_entrega", status: "em_rota_entrega", descricao: "Objeto saiu para entrega ao destinatário", naOrigem: false },
  em_rota_entrega: { tipo: "entrega_realizada", status: "entregue", descricao: "Entrega realizada com sucesso", naOrigem: false },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Simula o que o coletor faz na lista: muda a entrega, marca histórico pendente e enfileira o detalhe. */
async function mutarUmaVez(sql: Conexao, quantas: number): Promise<void> {
  const alvos = await sql<{ codigo_rastreio: string; status: string; bruto: Json }[]>`
    select codigo_rastreio, status, bruto from entregas
    where status in ('aguardando_coleta', 'coletada', 'em_transferencia', 'em_rota_entrega')
      and not ausente_no_portal and not historico_pendente and not formato_inesperado
    order by random() limit ${quantas}`;
  for (const alvo of alvos) {
    const passo = PROXIMO[alvo.status]!;
    const agora = new Date();
    const origem = alvo.bruto.origem as Json;
    const dest = alvo.bruto.destinatario as Json;
    const ocorrencia = {
      tipo: passo.tipo,
      descricao: passo.descricao,
      local: passo.naOrigem ? `Unidade ${origem.cidade as string}/${origem.uf as string}` : `${dest.cidade as string}/${dest.uf as string}`,
      ocorrido_em: agora.toISOString(),
    };
    const bruto = {
      ...alvo.bruto,
      status: passo.status,
      atualizado_em: agora.toISOString(),
      ultima_ocorrencia: ocorrencia,
      entregue_em: passo.status === "entregue" ? agora.toISOString() : null,
    };
    await sql.begin(async (tx) => {
      await tx`update entregas set status = ${passo.status}, atualizado_em = ${agora}, sincronizado_em = now(), visto_em = now(),
          entregue_em = ${passo.status === "entregue" ? agora : null}, ultima_ocorrencia = ${json(sql, ocorrencia)},
          bruto = ${json(sql, bruto)}, hash_lista = ${hashEntregaLista(bruto)}, historico_pendente = true
        where codigo_rastreio = ${alvo.codigo_rastreio}`;
      await tx`insert into fila_detalhes (codigo_rastreio, prioridade, ordem, motivo) values (${alvo.codigo_rastreio}, 1, 0, 'incremental')
        on conflict (codigo_rastreio) do update set prioridade = least(fila_detalhes.prioridade, 1), versao = fila_detalhes.versao + 1, solicitado_em = now()`;
    });
    log(`mudou ${alvo.codigo_rastreio}: ${alvo.status} -> ${passo.status}`);
  }
}

/** Simula o coletor atendendo a fila: completa o histórico a partir da `ultima_ocorrencia` da lista. */
async function atenderFila(sql: Conexao): Promise<void> {
  const prontos = await sql<{ codigo_rastreio: string; versao: number; prioridade: number }[]>`
    select codigo_rastreio, versao, prioridade from fila_detalhes
    where estado = 'pendente' and proxima_tentativa_em <= now()
      and prioridade <= 1 -- só o que a interface e o incremental pedem; a carga e a reconciliação semeadas ficam paradas na fila
      and solicitado_em < now() - (case when prioridade = 0 then interval '3 seconds' else interval '8 seconds' end)
    order by prioridade, solicitado_em limit 5`;
  for (const p of prontos) {
    await sql.begin(async (tx) => {
      const [e] = await tx<{ ultima_ocorrencia: Json | null; atualizado_em: Date | null }[]>`
        select ultima_ocorrencia, atualizado_em from entregas where codigo_rastreio = ${p.codigo_rastreio} for update`;
      if (e?.ultima_ocorrencia) {
        const u = e.ultima_ocorrencia;
        const [ultimaGuardada] = await tx<{ seq: number; tipo: string; ocorrido_em: Date }[]>`
          select seq, tipo, ocorrido_em from ocorrencias where codigo_rastreio = ${p.codigo_rastreio} order by seq desc limit 1`;
        const mesma = ultimaGuardada && ultimaGuardada.tipo === u.tipo && ultimaGuardada.ocorrido_em.getTime() === new Date(u.ocorrido_em as string).getTime();
        if (!mesma) {
          await tx`insert into ocorrencias (codigo_rastreio, seq, tipo, descricao, local, ocorrido_em, bruto)
            values (${p.codigo_rastreio}, ${ultimaGuardada ? ultimaGuardada.seq + 1 : 0}, ${u.tipo as string}, ${u.descricao as string}, ${u.local as string}, ${u.ocorrido_em as string}, ${json(sql, u)})`;
        }
      }
      await tx`update entregas set historico_pendente = false, historico_ate = atualizado_em, historico_sincronizado_em = now(), sincronizado_em = now()
        where codigo_rastreio = ${p.codigo_rastreio}`;
      await tx`delete from fila_detalhes where codigo_rastreio = ${p.codigo_rastreio} and versao = ${p.versao}`;
    });
    log(`histórico atualizado ${p.codigo_rastreio} (prioridade ${p.prioridade})`);
  }
}

/** Entrega nova: cópia de uma existente com outro código, registrada agora. */
async function criarNova(sql: Conexao): Promise<void> {
  const [modelo] = await sql<{ bruto: Json }[]>`select bruto from entregas where not formato_inesperado order by random() limit 1`;
  if (!modelo) return;
  const agora = new Date();
  const letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const codigo = "RC" + Array.from({ length: 10 }, () => letras[randomInt(letras.length)]).join("");
  const origem = modelo.bruto.origem as Json;
  const ocorrencia = {
    tipo: "entrega_registrada",
    descricao: "Entrega registrada no sistema da transportadora",
    local: `Unidade ${origem.cidade as string}/${origem.uf as string}`,
    ocorrido_em: agora.toISOString(),
  };
  const bruto = {
    ...modelo.bruto,
    codigo_rastreio: codigo,
    nota_fiscal: String(randomInt(20000, 999999)),
    pedido_cliente: `PED-${randomInt(100000, 999999)}`,
    status: "aguardando_coleta",
    entregue_em: null,
    criado_em: agora.toISOString(),
    atualizado_em: agora.toISOString(),
    ultima_ocorrencia: ocorrencia,
  };
  const { linha } = linhaEntrega(sql, { ...bruto, ocorrencias: [ocorrencia] }, agora);
  await sql.begin(async (tx) => {
    await inserir(tx as unknown as Conexao, "entregas", [linha], COLUNAS_ENTREGA);
    await inserir(tx as unknown as Conexao, "ocorrencias", [{ codigo_rastreio: codigo, seq: 0, ...ocorrencia, bruto: json(sql, ocorrencia) }], COLUNAS_OCORRENCIA);
  });
  log(`entrega nova ${codigo}`);
}

export async function mutar(sql: Conexao, intervaloS: number, sinal: { parar: boolean }): Promise<void> {
  log(`mutando a cada ${intervaloS} s (Ctrl+C para parar). Também simulo o coletor atendendo a fila de detalhes.`);
  while (!sinal.parar) {
    try {
      await mutarUmaVez(sql, 1 + randomInt(3));
      // As entregas geradas em sua maioria já estão finalizadas: repõe as em andamento com entregas novas.
      const [{ andamento }] = await sql<{ andamento: number }[]>`
        select count(*)::bigint as andamento from entregas where status in ('aguardando_coleta', 'coletada', 'em_transferencia', 'em_rota_entrega')`;
      if (andamento < 15) for (let i = 0; i < 3; i++) await criarNova(sql);
      else if (randomInt(10) < 3) await criarNova(sql);
      await atenderFila(sql);
      await sql`update estado_coletor set ultimo_ciclo_em = now(), marca_incremental = now(), atualizado_em = now() where id = 1`;
    } catch (erro) {
      log(`erro no laço: ${(erro as Error).message}`);
    }
    // Atende a fila com mais frequência que as mutações, para o pedido da interface resolver logo.
    for (let t = 0; t < intervaloS && !sinal.parar; t++) {
      await sleep(1000);
      if (t % 2 === 1) await atenderFila(sql).catch(() => {});
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      total: { type: "string", default: "1940" },
      semente: { type: "string", default: "1" },
      mutar: { type: "boolean", default: false },
      "sem-semear": { type: "boolean", default: false },
      intervalo: { type: "string", default: "4" },
      forcar: { type: "boolean", default: false },
      "aviso-portal": { type: "string" },
    },
  });
  if (process.env.NODE_ENV === "production") throw new Error("semear.ts é só para desenvolvimento");
  const sql = criarConexao();
  try {
    if (!values["sem-semear"]) {
      const r = await semear(sql, {
        total: Number(values.total),
        semente: Number(values.semente),
        forcar: values.forcar,
        avisoPortal: values["aviso-portal"] as "mudanca" | "descontinuacao" | undefined,
      });
      log(`semeadas ${r.entregas} entregas e ${r.ocorrencias} ocorrências`);
      log(`casos de borda: ${JSON.stringify(r.casos)}`);
    }
    if (values.mutar) {
      const sinal = { parar: false };
      process.on("SIGINT", () => {
        sinal.parar = true;
      });
      await mutar(sql, Number(values.intervalo), sinal);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}
