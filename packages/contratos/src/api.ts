/**
 * Schemas Zod das respostas da NOSSA API (`/api/...`), compartilhados entre a API e a interface.
 * Não confundir com `portal.ts`, que descreve a API do portal RotaCerta.
 *
 * Regras de desenho:
 * - A API só lê o nosso banco, e o banco guarda o que o portal mandou (inclusive entregas com
 *   `formato_inesperado`). Por isso os campos de dados da entrega são anuláveis e os textos
 *   (`status`, `tipo`) são abertos: um status novo ou um campo faltando não pode derrubar a tela.
 * - Datas e horas saem em ISO 8601 (UTC, `Z`); `previsao_entrega` sai como texto `AAAA-MM-DD`.
 *   Dinheiro e peso saem como número (o banco guarda `numeric`).
 * - Nada aqui expõe a sessão do portal (`sessao_portal`) nem o `envio_link`.
 */
import { z } from "zod";
import { ORDENACOES, UFS } from "./constantes.ts";
import { Data, DataHora, StatusEntrega } from "./portal.ts";

// ---------------------------------------------------------------------------
// Erros
// ---------------------------------------------------------------------------

/** Corpo de qualquer resposta de erro da nossa API. */
export const ErroApiResposta = z.object({
  erro: z.string(),
  mensagem: z.string(),
});
export type ErroApiResposta = z.output<typeof ErroApiResposta>;

// ---------------------------------------------------------------------------
// Entregas
// ---------------------------------------------------------------------------

/** Texto que pode faltar quando a entrega tem formato inesperado. */
const TextoOuNulo = z.string().nullable();

/** Evento do histórico. Todos os campos são anuláveis: vêm do JSON do portal. */
export const OcorrenciaApi = z.object({
  tipo: TextoOuNulo,
  descricao: TextoOuNulo,
  local: TextoOuNulo,
  ocorrido_em: DataHora.nullable(),
});
export type OcorrenciaApi = z.output<typeof OcorrenciaApi>;

/** Evento do histórico guardado, com a posição (`seq`; 0 = `entrega_registrada`). */
export const OcorrenciaHistorico = OcorrenciaApi.extend({
  seq: z.int().nonnegative(),
});
export type OcorrenciaHistorico = z.output<typeof OcorrenciaHistorico>;

const EstadoFilaDetalhe = z.enum(["pendente", "esgotada"]);

/** Uma entrega na lista. */
export const EntregaItem = z.object({
  codigo_rastreio: z.string(),
  nota_fiscal: TextoOuNulo,
  pedido_cliente: TextoOuNulo,
  destinatario: z.object({ nome: TextoOuNulo, cidade: TextoOuNulo, uf: TextoOuNulo }),
  origem: z.object({ cidade: TextoOuNulo, uf: TextoOuNulo }),
  /** Como o portal informa. A tradução para rótulo amigável é da interface. */
  status: TextoOuNulo,
  previsao_entrega: Data.nullable(),
  entregue_em: DataHora.nullable(),
  criado_em: DataHora.nullable(),
  atualizado_em: DataHora.nullable(),
  ultima_ocorrencia: OcorrenciaApi.nullable(),
  /** Última gravação vinda do portal (a interface a usa para destacar o que mudou). */
  sincronizado_em: DataHora,
  historico_pendente: z.boolean(),
  /** Estado do pedido de histórico no momento da leitura da lista. */
  estado_fila_historico: EstadoFilaDetalhe.nullable().optional(),
  formato_inesperado: z.boolean(),
  ausente_no_portal: z.boolean(),
});
export type EntregaItem = z.output<typeof EntregaItem>;

/** Resposta de `GET /api/entregas`. */
export const ListaEntregasApi = z.object({
  itens: z.array(EntregaItem),
  pagina: z.int().positive(),
  por_pagina: z.int().positive(),
  total: z.int().nonnegative(),
  total_paginas: z.int().nonnegative(),
  /** Maior `sincronizado_em` da base inteira: se mudou, algo foi gravado. Nulo com o banco vazio. */
  atualizado_ate: DataHora.nullable(),
});
export type ListaEntregasApi = z.output<typeof ListaEntregasApi>;

const BooleanoDaUrl = z.preprocess(
  (v) => (typeof v === "string" ? ["true", "1", "sim"].includes(v.toLowerCase()) : v),
  z.boolean(),
);

export const RecorteListaApi = z.enum(["em_transito", "atrasadas", "entregues_hoje"]);

/** A data do filtro segue o calendário de São Paulo, com precisão de minutos. */
const DataHoraDoFiltro = z.iso.datetime({ local: true, precision: -1 }).length(16)
  .refine((valor) => !valor.startsWith("0000-"));

/** Parâmetros de `GET /api/entregas` (vêm da query string, sempre como texto). */
export const ParametrosListaApi = z.object({
  pagina: z.coerce.number().int().min(1).default(1),
  por_pagina: z.coerce.number().int().min(1).max(100).default(20),
  status: StatusEntrega.optional(),
  recorte: RecorteListaApi.optional(),
  uf_destino: z.enum(UFS).optional(),
  atualizado_desde: DataHoraDoFiltro.optional(),
  busca: z.string().trim().min(1).max(200).optional(),
  ordenar: z.enum(ORDENACOES).default("-criado_em"),
  incluir_ausentes: BooleanoDaUrl.default(false),
});
export type ParametrosListaApi = z.input<typeof ParametrosListaApi>;

/** Alerta aberto de fidelidade da cópia (tabela `alertas`). */
export const AlertaApi = z.object({
  id: z.int(),
  chave: z.string(),
  tipo: z.string(),
  codigo_rastreio: z.string().nullable(),
  detalhes: z.record(z.string(), z.unknown()),
  contagem: z.int(),
  primeiro_em: DataHora,
  ultimo_em: DataHora,
});
export type AlertaApi = z.output<typeof AlertaApi>;

/** Resposta de `GET /api/entregas/:codigo`. */
export const EntregaDetalheApi = EntregaItem.extend({
  peso_kg: z.number().nullable(),
  volumes: z.int().nullable(),
  valor_mercadoria: z.number().nullable(),
  valor_frete: z.number().nullable(),
  /** Campos que falharam na validação (só quando `formato_inesperado`). */
  campos_invalidos: z.array(z.string()),
  ausente_desde: DataHora.nullable(),
  historico_ate: DataHora.nullable(),
  historico_sincronizado_em: DataHora.nullable(),
  visto_em: DataHora,
  /** Histórico completo, ordenado por `seq`. Vazio enquanto o detalhe não foi buscado. */
  ocorrencias: z.array(OcorrenciaHistorico),
  alertas: z.array(AlertaApi),
  /** Pedido de detalhe desta entrega na fila do coletor, se houver. */
  fila: z
    .object({
      prioridade: z.int(),
      estado: EstadoFilaDetalhe,
      tentativas: z.int().nonnegative(),
      /** Com `tentativas > 0` e no futuro: o portal falhou para esta entrega e o coletor espera até lá. */
      proxima_tentativa_em: DataHora,
    })
    .nullable(),
});
export type EntregaDetalheApi = z.output<typeof EntregaDetalheApi>;

/** Resposta de `POST /api/entregas/:codigo/atualizar`: o pedido como ficou na fila. */
export const PedidoAtualizacaoApi = z.object({
  codigo_rastreio: z.string(),
  prioridade: z.int(),
  estado: z.enum(["pendente", "esgotada"]),
  versao: z.int(),
  solicitado_em: DataHora,
  tentativas: z.int().nonnegative(),
  /** O backoff de uma falha anterior é mantido: o pedido não fura a espera do portal. */
  proxima_tentativa_em: DataHora,
});
export type PedidoAtualizacaoApi = z.output<typeof PedidoAtualizacaoApi>;

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/** Parâmetros de `GET /api/status`: os mesmos critérios de ausentes da lista, para os totais baterem. */
export const ParametrosStatusApi = z.object({ incluir_ausentes: BooleanoDaUrl.default(false) });

/** Resposta de `GET /api/status`: os status que existem no banco (sem as ausentes, salvo `incluir_ausentes`). */
export const StatusApi = z.object({
  itens: z.array(z.object({ status: z.string(), total: z.int().nonnegative() })),
  /** Entregas contadas (com ou sem status), com o mesmo critério de ausentes dos `itens`. É o total da lista sem filtro. */
  total: z.int().nonnegative(),
  /** Entregas marcadas como ausentes no portal, contadas à parte. */
  ausentes: z.int().nonnegative(),
});
export type StatusApi = z.output<typeof StatusApi>;

// ---------------------------------------------------------------------------
// Painel
// ---------------------------------------------------------------------------

const ContagemPainel = z.int().nonnegative();

/** Resposta de `GET /api/painel`, calculada sobre as entregas visíveis da base local. */
export const PainelApi = z.object({
  indicadores: z.object({
    pontualidade: z.object({ no_prazo: ContagemPainel, avaliadas: ContagemPainel }),
    em_transito: ContagemPainel,
    atrasadas: ContagemPainel,
    tempo_medio: z.object({
      horas: z.number().nonnegative().nullable(),
      avaliadas: ContagemPainel,
      elegiveis: ContagemPainel,
    }),
  }),
  por_uf: z.array(z.object({
    uf: z.enum(UFS),
    em_transito: ContagemPainel,
    ultima_mudanca_em: DataHora.nullable(),
  })),
  transito_sem_uf: ContagemPainel,
  por_status: z.array(z.object({ status: TextoOuNulo, total: ContagemPainel })),
  por_dia: z.array(z.object({
    dia: Data,
    /** Entregas registradas no dia: o que o portal chama de "Despachadas" no gráfico de 14 dias. */
    criadas: ContagemPainel,
    /** Entregas pela primeira saída de filial registrada no histórico (não é a série do portal). */
    despachadas: ContagemPainel,
    entregues: ContagemPainel,
  })).length(14),
  recentes: z.array(z.object({
    codigo_rastreio: z.string(),
    destinatario_nome: TextoOuNulo,
    destinatario_cidade: TextoOuNulo,
    destinatario_uf: TextoOuNulo,
    status: TextoOuNulo,
    previsao_entrega: Data.nullable(),
    atualizado_em: DataHora,
    sincronizado_em: DataHora,
    historico_pendente: z.boolean(),
    estado_fila_historico: EstadoFilaDetalhe.nullable(),
  })).max(8),
});
export type PainelApi = z.output<typeof PainelApi>;

// ---------------------------------------------------------------------------
// Sincronização
// ---------------------------------------------------------------------------

export const ROTAS_PORTAL = ["login", "renovar", "conta", "lista", "detalhe", "painel"] as const;

export const RotaSaudeApi = z.object({
  rota: z.string(),
  /** `ok`, `lenta`, `limitada`, `falhando` ou `desconhecido` (aberto: aceita valores novos). */
  estado: z.string(),
  desde: DataHora,
  ultimo_sucesso_em: DataHora.nullable(),
  ultima_falha_em: DataHora.nullable(),
  falhas_consecutivas: z.int().nonnegative(),
  ultimo_erro: z.string().nullable(),
  latencia_ms: z.int().nullable(),
});
export type RotaSaudeApi = z.output<typeof RotaSaudeApi>;

/** Tipos de alerta que a interface mostra numa faixa no topo de todas as telas. */
export const TIPOS_AVISO_PORTAL = ["mudanca_no_portal", "portal_descontinuacao"] as const;

/** Uma rota em `falhando` há mais tempo que isto é falha técnica persistente (aviso `falha_tecnica`). */
export const FALHA_PERSISTENTE_SEGUNDOS = 60;

/**
 * Aviso sobre o PORTAL (não sobre uma entrega), para a faixa no topo de todas as telas:
 * - `mudanca_no_portal` (alerta do coletor): algo técnico mudou e os dados podem estar velhos;
 * - `portal_descontinuacao` (alerta do coletor): o portal anunciou o fim de um recurso;
 * - `falha_tecnica` (derivado de `saude_rotas`): uma rota está `falhando` há mais de
 *   `FALHA_PERSISTENTE_SEGUNDOS` (o `painel` não gera aviso: só afeta a conferência de contagens).
 * Textos já redigidos (sem segredos) e curtos; o aviso some quando o alerta é resolvido ou a rota volta a `ok`.
 */
export const AvisoPortalApi = z.object({
  id: z.int(),
  /** `mudanca_no_portal`, `portal_descontinuacao` ou `falha_tecnica` (aberto: a interface ignora o que não conhece). */
  tipo: z.string(),
  rota: z.string().nullable(),
  /** Status HTTP que revelou a mudança, quando há. */
  status: z.int().nullable(),
  codigo: z.string().nullable(),
  evidencia: z.string().nullable(),
  /** Alerta: desde quando os dados podem estar velhos (se faltar, o `primeiro_em` dele). Falha: desde quando a rota falha. */
  desde: DataHora,
  ultimo_em: DataHora,
  /** Só em `falha_tecnica`: último sucesso da rota (nulo se nunca houve). */
  ultimo_sucesso_em: DataHora.nullable(),
  /** Só em `falha_tecnica`: último erro, redigido e curto. */
  ultimo_erro: z.string().nullable(),
  falhas_consecutivas: z.int().nonnegative().nullable(),
});
export type AvisoPortalApi = z.output<typeof AvisoPortalApi>;

/** Etapas da varredura de reconciliação, na ordem em que o coletor as percorre. */
export const ETAPAS_VARREDURA = ["lendo", "candidatas", "painel"] as const;

/**
 * Resumo da última varredura concluída (`estado_coletor.ultima_reconciliacao_resumo`, jsonb
 * gravado pelo coletor). Cada campo é opcional: o que faltar ou vier em formato inesperado sai
 * nulo, sem derrubar a resposta.
 */
export const ResumoReconciliacaoApi = z.object({
  /** Entregas lidas na varredura. */
  entregas: z.int().nonnegative().nullable(),
  /** Entregas cuja lista mudou sem o `atualizado_em` avançar (hash diferente). */
  divergencias: z.int().nonnegative().nullable(),
  /** Entregas que não apareceram na varredura e foram conferidas pelo detalhe. */
  candidatas: z.int().nonnegative().nullable(),
  /** Candidatas confirmadas como ausentes no portal. */
  ausentes_marcadas: z.int().nonnegative().nullable(),
  /** A contagem por status bateu com a do painel do portal? Nulo se a conferência não ocorreu. */
  painel_confere: z.boolean().nullable(),
  /** Duração da varredura em segundos, se o coletor informou. */
  duracao_s: z.number().nonnegative().nullable(),
});
export type ResumoReconciliacaoApi = z.output<typeof ResumoReconciliacaoApi>;

/**
 * Estado da reconciliação (varredura completa da lista), lido de `estado_coletor` e do pedido de
 * "reconciliar agora" de `atividade_interface`. Antes da primeira varredura tudo é nulo ou falso.
 */
export const ReconciliacaoApi = z.object({
  varredura_id: z.int().nonnegative(),
  varredura_offset: z.int().nullable(),
  /** Início da última varredura (em andamento ou concluída). */
  varredura_iniciada_em: DataHora.nullable(),
  varredura_teve_erro: z.boolean(),
  /** Fim da última varredura completa. */
  ultima_em: DataHora.nullable(),
  /** Há varredura em andamento (a etapa não é nula). */
  em_andamento: z.boolean(),
  /** `lendo`, `candidatas`, `painel` ou nulo (nenhuma em andamento). Aberto: aceita etapas novas. */
  etapa: z.string().nullable(),
  /** Total de entregas informado pelo portal no início da varredura. */
  total_inicial: z.int().nonnegative().nullable(),
  passadas_complementares: z.int().nonnegative(),
  /** Progresso da leitura (0 a 100): só com varredura em andamento; 100 depois da etapa de leitura. */
  percentual: z.number().nullable(),
  /** Quando "reconciliar agora" foi pedido pela última vez. */
  pedido_em: DataHora.nullable(),
  /** O pedido é mais novo que o início da última varredura: o coletor ainda não começou a atendê-lo. */
  pedido_pendente: z.boolean(),
  /** Resumo da última varredura concluída; nulo se ainda não houve ou se não for um objeto. */
  resumo: ResumoReconciliacaoApi.nullable(),
});
export type ReconciliacaoApi = z.output<typeof ReconciliacaoApi>;

/**
 * Resposta de `POST /api/reconciliar`. `registrado` é falso quando o pedido não foi regravado
 * (já havia um com menos de 30 s, ou uma varredura estava em andamento): a resposta traz então o
 * pedido existente e o estado atual.
 */
export const PedidoReconciliacaoApi = z.object({
  registrado: z.boolean(),
  reconciliar_pedido_em: DataHora.nullable(),
  reconciliacao: ReconciliacaoApi,
});
export type PedidoReconciliacaoApi = z.output<typeof PedidoReconciliacaoApi>;

export const SincronizacaoApi = z.object({
  /** Relógio do servidor da API, para a interface calcular "há X s" sem depender do relógio do navegador. */
  agora: DataHora,
  coletor: z.object({
    /** `iniciando`, `carga`, `operando`, `espera` ou `parado`; nulo se o coletor nunca gravou o estado. */
    modo: z.string().nullable(),
    motivo_modo: z.string().nullable(),
    portal_url: z.string().nullable(),
    atualizado_em: DataHora.nullable(),
    ultimo_ciclo_em: DataHora.nullable(),
  }),
  /** Carga inicial (fase A). */
  carga: z.object({
    concluida: z.boolean(),
    offset: z.int().nonnegative(),
    total_inicial: z.int().nullable(),
    iniciada_em: DataHora.nullable(),
    complementar: z.boolean(),
    /** 0 a 100, ou nulo se o total ainda é desconhecido. */
    percentual: z.number().nullable(),
  }),
  incremental: z.object({
    marca: DataHora.nullable(),
    ultimo_ciclo_em: DataHora.nullable(),
  }),
  reconciliacao: ReconciliacaoApi,
  /** Última resposta de `/conta/estado`, só com campos sem segredo. */
  conta: z
    .object({
      nome_empresa: z.string().nullable(),
      liberado: z.boolean().nullable(),
      encerrado: z.boolean().nullable(),
      fim_em: z.string().nullable(),
    })
    .nullable(),
  rotas: z.array(RotaSaudeApi),
  fila: z.object({
    pendentes: z.int().nonnegative(),
    esgotadas: z.int().nonnegative(),
    por_prioridade: z.array(
      z.object({ prioridade: z.int(), pendentes: z.int().nonnegative(), esgotadas: z.int().nonnegative() }),
    ),
    /** Até 10 entregas esgotadas, com o último erro já com segredos redigidos. */
    esgotadas_itens: z.array(
      z.object({ codigo_rastreio: z.string(), tentativas: z.int().nonnegative(), ultimo_erro: z.string().nullable() }),
    ),
  }),
  /** Entregas com histórico por buscar (não ausentes). */
  historicos_pendentes: z.int().nonnegative(),
  /** Contagem local × contagem do painel do portal, por status. */
  contagem: z.object({
    itens: z.array(
      z.object({
        status: z.string(),
        local: z.int().nonnegative(),
        /** Nulo se o coletor ainda não gravou a contagem do painel. */
        painel: z.int().nonnegative().nullable(),
      }),
    ),
    /** Entregas locais sem status (formato inesperado): a soma das linhas + isto = `total_local`. */
    sem_status: z.int().nonnegative(),
    total_local: z.int().nonnegative(),
    total_painel: z.int().nonnegative().nullable(),
    divergente_ciclos: z.int().nonnegative(),
  }),
  entregas: z.object({
    total: z.int().nonnegative(),
    ausentes: z.int().nonnegative(),
    formato_inesperado: z.int().nonnegative(),
    /** Até 20 de cada, para a página listar quais são. */
    ausentes_itens: z.array(z.object({ codigo_rastreio: z.string(), ausente_desde: DataHora.nullable() })),
    formato_inesperado_itens: z.array(z.object({ codigo_rastreio: z.string(), campos_invalidos: z.array(z.string()) })),
  }),
  /** Faixa de aviso do portal para todas as telas: mudança técnica, falha de rota e descontinuação (no máximo 12). */
  avisos_portal: z.array(AvisoPortalApi),
  alertas: z.object({
    abertos: z.int().nonnegative(),
    /** Os 20 mais recentes. */
    itens: z.array(AlertaApi),
  }),
  /** Só números (lista permitida): valores aninhados saem achatados como `grupo.chave`. */
  contadores: z.record(z.string(), z.number()),
});
export type SincronizacaoApi = z.output<typeof SincronizacaoApi>;
