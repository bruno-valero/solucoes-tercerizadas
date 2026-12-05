import type { StatusConhecido } from "@rotacerta/contratos";

export const FUSO_ENTREGAS = "America/Sao_Paulo";

export const STATUS_TRANSITO_LOCAL = [
  "coletada", "em_transferencia", "em_rota_entrega", "ocorrencia",
] satisfies StatusConhecido[];

export const STATUS_ABERTOS = ["aguardando_coleta", ...STATUS_TRANSITO_LOCAL];
