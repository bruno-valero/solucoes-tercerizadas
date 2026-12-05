/**
 * Schemas Zod das respostas da API do portal RotaCerta (`/api/_/...`).
 *
 * Legenda da origem de cada informação:
 * - observado: visto em resposta real salva em `amostras-api/`
 * - inferido:  deduzido do bundle do front-end, sem amostra real
 *
 * Política de tolerância ("o portal pode evoluir e a aplicação não deve quebrar"):
 * - Campos novos/desconhecidos: `z.object` os DESCARTA na saída em vez de falhar.
 *   Para não perdê-los, o coletor deve guardar também o JSON bruto de cada entrega.
 * - Enums (status, tipo de ocorrência, códigos): aceitam qualquer texto não vazio.
 *   Valores fora da lista conhecida passam na validação; quem consome decide como exibir.
 * - Formato de campos existentes (datas, números): validados com rigor. Se mudarem,
 *   é quebra de contrato e precisa aparecer no log, não ser engolida em silêncio.
 */
import { z } from "zod";
import type { StatusConhecido, TipoOcorrenciaConhecido } from "./constantes.ts";
import { ORDENACOES } from "./constantes.ts";

// ---------------------------------------------------------------------------
// Primitivos
// ---------------------------------------------------------------------------

/** Data e hora ISO 8601 com fuso, ex.: `2026-12-04T19:25:27-03:00`. observado */
export const DataHora = z.iso.datetime({ offset: true });

/** Data sem hora, ex.: `2026-12-07`. observado (`previsao_entrega`, `por_dia[].dia`) */
export const Data = z.iso.date();

/** UF com duas letras. observado */
export const Uf = z.string().length(2);

/** Texto não vazio que aceita valores fora da lista conhecida, mantendo o autocomplete. */
const enumAberto = <T extends string>() =>
  z
    .string()
    .min(1)
    .transform((s): T | (string & {}) => s);

/** Status da entrega, como o portal informa. Ver `STATUS_CONHECIDOS`. observado */
export const StatusEntrega = enumAberto<StatusConhecido>();
export type StatusEntrega = z.output<typeof StatusEntrega>;

/** Tipo de ocorrência. Ver `TIPOS_OCORRENCIA_CONHECIDOS`. observado */
export const TipoOcorrencia = enumAberto<TipoOcorrenciaConhecido>();
export type TipoOcorrencia = z.output<typeof TipoOcorrencia>;

// ---------------------------------------------------------------------------
// Entregas
// ---------------------------------------------------------------------------

/** Unidade da RotaCerta que despachou. observado */
export const Origem = z.object({
  cidade: z.string(),
  uf: Uf,
});

/** observado */
export const Destinatario = z.object({
  nome: z.string(),
  cidade: z.string(),
  uf: Uf,
});

/** Um evento no histórico da entrega. observado */
export const Ocorrencia = z.object({
  tipo: TipoOcorrencia,
  descricao: z.string(),
  /** Ex.: "Unidade Curitiba/PR" ou "Campina Grande/PB". Texto livre. */
  local: z.string(),
  ocorrido_em: DataHora,
});
export type Ocorrencia = z.output<typeof Ocorrencia>;

/** Entrega como vem na LISTA (`GET /v2/entregas`): sem histórico, só a última ocorrência. observado */
export const EntregaResumo = z.object({
  /** Chave única da entrega, ex.: `RCRZ2V5J87FZ`. */
  codigo_rastreio: z.string().min(1),
  nota_fiscal: z.string(),
  pedido_cliente: z.string(),
  destinatario: Destinatario,
  origem: Origem,
  peso_kg: z.number(),
  volumes: z.int(),
  valor_mercadoria: z.number(),
  valor_frete: z.number(),
  status: StatusEntrega,
  previsao_entrega: Data,
  /** Preenchido só quando entregue. observado: null e data. */
  entregue_em: DataHora.nullable(),
  /** "Quando a entrega foi registrada" (datas do portal). */
  criado_em: DataHora,
  /** "Quando foi atualizada pela última vez". Base da sincronização incremental. */
  atualizado_em: DataHora,
  /**
   * Nunca veio nulo nas amostras. Aceito nulo por defesa, porque o front-end não usa
   * este campo. Comparado ao histórico salvo, indica se o histórico está atrasado.
   */
  ultima_ocorrencia: Ocorrencia.nullable(),
});
export type EntregaResumo = z.output<typeof EntregaResumo>;

/** Entrega como vem no DETALHE (`GET /v2/entregas/{codigo}`): inclui o histórico completo. observado */
export const EntregaDetalhe = EntregaResumo.extend({
  /** Em ordem cronológica, do registro à última ocorrência. observado */
  ocorrencias: z.array(Ocorrencia),
});
export type EntregaDetalhe = z.output<typeof EntregaDetalhe>;

/** Envelope de paginação. observado */
export const paginado = <T extends z.ZodType>(item: T) =>
  z.object({
    itens: z.array(item),
    pagina: z.int().positive(),
    por_pagina: z.int().positive(),
    total: z.int().nonnegative(),
    total_paginas: z.int().nonnegative(),
  });

/** Lista com itens validados todos de uma vez: um item inválido reprova a página inteira. */
export const ListaEntregas = paginado(EntregaResumo);
export type ListaEntregas = z.output<typeof ListaEntregas>;

/**
 * Lista com itens ainda não validados. Para o coletor validar item a item
 * (`EntregaResumo.safeParse`) e isolar um item problemático sem perder a página.
 */
export const ListaEntregasBruta = paginado(z.unknown());

/**
 * Parâmetros de `GET /v2/entregas`. inferido (bundle). Valores vazios não são enviados.
 * Validado no lote de validação (`amostras-api/validacao/`): `por_pagina` é recortado em
 * silêncio para 50; `atualizado_desde` é inclusivo e aceita ISO com fuso, sem fuso
 * (= −03:00, como a tela envia: `2026-12-04T19:00`), UTC com `Z` e só até os minutos.
 */
export const ParametrosListaEntregas = z.object({
  pagina: z.int().positive().optional(),
  /** A tela usa 20 (lista) e 8 (painel). */
  por_pagina: z.int().positive().optional(),
  /** Busca por código, nota fiscal ou destinatário. */
  busca: z.string().optional(),
  status: z.string().optional(),
  uf_destino: z.string().optional(),
  atualizado_desde: z.string().optional(),
  /** Padrão da tela: `-criado_em`. */
  ordenar: z.enum(ORDENACOES).optional(),
});
export type ParametrosListaEntregas = z.input<typeof ParametrosListaEntregas>;

// ---------------------------------------------------------------------------
// Autenticação
// ---------------------------------------------------------------------------

/** Corpo de `POST /auth/sessao`. inferido (bundle) */
export const PedidoSessao = z.object({
  login: z.string(),
  senha: z.string(),
});

/**
 * Resposta de `POST /auth/sessao` (login) e de `POST /auth/renovar`. observado nas duas.
 * Também define o cookie HttpOnly `rc_rt` (Path=/api/_/auth, Max-Age=28800 = 8 h),
 * usado por `/auth/renovar`. O token vale cerca de 4 minutos.
 */
export const RespostaSessao = z.object({
  /** JWT para `Authorization: Bearer <token>`. */
  access_token: z.string().min(1),
  expira_em: DataHora,
  /** false enquanto o portal "prepara o ambiente" da conta. */
  liberado: z.boolean(),
});
export type RespostaSessao = z.output<typeof RespostaSessao>;

// ---------------------------------------------------------------------------
// Conta, painel, perfil e envio
// ---------------------------------------------------------------------------

/**
 * `GET /conta/estado`. observado
 * Quando `liberado` é false e `encerrado` é false, o ambiente está sendo preparado:
 * a tela mostra "As entregas da sua empresa estão sendo carregadas" e consulta de novo a cada 3 s.
 * Quando `encerrado` é true: "O período de acesso às entregas terminou". inferido (bundle)
 */
export const ContaEstado = z.object({
  nome_empresa: z.string(),
  login: z.string(),
  liberado: z.boolean(),
  /** Fim do acesso às entregas. */
  fim_em: DataHora,
  /** Segredo da página de envio do repositório (`/entrega/{envio_link}`). Não registrar em log. */
  envio_link: z.string(),
  encerrado: z.boolean(),
  prazo_envio_em: DataHora,
  /** observado: "respondido"; inferido (bundle): "pendente". */
  perfil: enumAberto<"pendente" | "respondido">(),
});
export type ContaEstado = z.output<typeof ContaEstado>;

/**
 * `GET /v2/painel/resumo`. observado
 * Não precisa ser guardado: o desafio diz que os indicadores se calculam a partir das entregas.
 * Útil para conferir os nossos totais contra os do portal.
 */
export const PainelResumo = z.object({
  /** Contagem por status, ex.: `{ entregue: 1483, ... }`. */
  por_status: z.record(z.string(), z.int().nonnegative()),
  entregues_hoje: z.int().nonnegative(),
  por_dia: z.array(
    z.object({
      dia: Data,
      criadas: z.int().nonnegative(),
      entregues: z.int().nonnegative(),
    }),
  ),
  indicadores: z.object({
    /** Fração de 0 a 1, ex.: 0.925. */
    pontualidade: z.number(),
    em_transito: z.int().nonnegative(),
    atrasadas: z.int().nonnegative(),
    tempo_medio_dias: z.number(),
  }),
  /** Contagem por UF de destino, só das entregas em trânsito. */
  por_uf: z.record(z.string(), z.int().nonnegative()),
});
export type PainelResumo = z.output<typeof PainelResumo>;

/**
 * `GET /conta/perfil`: questionário do processo seletivo. Fora do escopo do coletor.
 * observado só com `questoes: []`; a forma das questões é inferida (bundle): `id`, `tipo`, `total`...
 */
export const ContaPerfil = z.object({
  nome: z.string(),
  respondido: z.boolean(),
  questoes: z.array(z.looseObject({ id: z.union([z.string(), z.number()]), tipo: z.string() })),
});

/** `GET /api/_/envio/{envio_link}`: página de envio do repositório. Fora do escopo do coletor. observado */
export const EnvioInfo = z.object({
  nome: z.string(),
  prazo_envio_em: DataHora,
  ultimo_envio_em: DataHora.nullable(),
});

// ---------------------------------------------------------------------------
// Erros e limite de requisições
// ---------------------------------------------------------------------------

/**
 * Corpo de erro JSON. observado (404). O front-end trata a ausência dos campos
 * com padrões ("erro" e "Erro {status}"), então os dois são opcionais aqui também.
 * Atenção: 503 de manutenção pode vir em HTML, não JSON. inferido (bundle)
 */
export const ErroApi = z.object({
  erro: z.string().optional(),
  mensagem: z.string().optional(),
});
export type ErroApi = z.output<typeof ErroApi>;

/**
 * Cabeçalhos de limite em rotas `/v2/...`. observado: limite 20, reset de 3–5 s.
 * Não aparecem em `/auth/*` nem em `/conta/*`. `Retry-After` em 429: ainda não observado.
 */
export const CabecalhosLimite = z.object({
  "x-ratelimit-limit": z.coerce.number().int(),
  "x-ratelimit-remaining": z.coerce.number().int(),
  /** Segundos até a janela reiniciar. */
  "x-ratelimit-reset": z.coerce.number(),
});
export type CabecalhosLimite = z.output<typeof CabecalhosLimite>;
