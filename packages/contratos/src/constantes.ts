/**
 * Constantes do portal RotaCerta extraídas do bundle do front-end (portal-web/3.4.1)
 * e confirmadas, quando indicado, por respostas reais em `amostras-api/`.
 */

/** Cabeçalho que o front-end do portal envia em toda requisição. Fonte: bundle. */
export const CLIENTE_PORTAL = "portal-web/3.4.1";

/** Prefixo de todas as rotas da API. Fonte: bundle (`fetch(\`/api/_${e}\`)`). */
export const PREFIXO_API = "/api/_";

/**
 * Status de entrega conhecidos, na ordem do ciclo de vida.
 * Fonte: bundle (mapa de rótulos `ug`) e observado em `painel_resumo.json` (`por_status`).
 */
export const STATUS_CONHECIDOS = [
  "aguardando_coleta",
  "coletada",
  "em_transferencia",
  "em_rota_entrega",
  "ocorrencia",
  "entregue",
  "devolvida",
  "cancelada",
] as const;
export type StatusConhecido = (typeof STATUS_CONHECIDOS)[number];

/** Rótulos amigáveis exibidos pelo portal. Fonte: bundle (`ug`). */
export const ROTULO_STATUS: Record<StatusConhecido, string> = {
  aguardando_coleta: "Aguardando coleta",
  coletada: "Coletada",
  em_transferencia: "Em transferência",
  em_rota_entrega: "Saiu para entrega",
  ocorrencia: "Com ocorrência",
  entregue: "Entregue",
  devolvida: "Devolvida",
  cancelada: "Cancelada",
};

/** Status finais: a entrega não muda mais. Fonte: bundle (`dM`). */
export const STATUS_FINAIS = ["entregue", "devolvida", "cancelada"] as const satisfies readonly StatusConhecido[];

/** Status contados como "em trânsito" no painel. Fonte: bundle (`cS`). */
export const STATUS_EM_TRANSITO = [
  "aguardando_coleta",
  "coletada",
  "em_transferencia",
  "em_rota_entrega",
] as const satisfies readonly StatusConhecido[];

/**
 * Tipos de ocorrência conhecidos. NÃO estão no bundle (a tela só exibe `descricao`);
 * todos foram observados em respostas reais (amostras de 04/12 ou base sincronizada em 05/12).
 * Podem existir outros: trate como lista aberta.
 */
export const TIPOS_OCORRENCIA_CONHECIDOS = [
  "entrega_registrada",
  "coleta_realizada",
  "saida_filial",
  "saiu_para_entrega",
  "nova_tentativa", // observado no lote de validação: leva a em_rota_entrega
  "entrega_realizada",
  "atraso_transferencia",
  "avaria",
  "devolucao",
  "cancelamento",
  // Observados na base real sincronizada em 05/12 (fora das amostras de amostras-api/); o status que
  // o portal dá quando um deles é a última ocorrência ainda não foi observado (docs/modelo/estados.md).
  "destinatario_ausente",
  "endereco_nao_localizado",
] as const;
export type TipoOcorrenciaConhecido = (typeof TIPOS_OCORRENCIA_CONHECIDOS)[number];

/** Valores aceitos em `ordenar` na lista de entregas. Fonte: bundle (select "Ordenar por"). */
export const ORDENACOES = ["-criado_em", "-atualizado_em", "atualizado_em"] as const;

/** UFs do filtro `uf_destino`. Fonte: bundle (`XN`). */
export const UFS = "AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" ");

/**
 * Códigos de erro conhecidos no corpo `{ erro, mensagem }`.
 * - observado: `nao_encontrado` (404 em `entrega_detalhe_inexistente.json`)
 * - inferido (bundle): os demais
 */
export const CODIGOS_ERRO_CONHECIDOS = [
  "token_expirado", //       401 em rota autenticada → chamar /auth/renovar
  "nao_encontrado", //       404
  "credenciais_invalidas", // login ou senha errados
  "limite_excedido", //      muitas tentativas de login: "aguarde alguns minutos"
  "conta_nao_ativada", //    login recusado
  "acesso_expirado", //      login recusado: período de acesso terminou
] as const;
