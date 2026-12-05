/** Adaptador HTTP da porta de reconciliação. */
import type { PortaDeReconciliacao } from "../aplicacao/portas.ts";
import { pedirReconciliacao } from "./api.ts";

export const portaReconciliacaoHttp: PortaDeReconciliacao = { pedir: pedirReconciliacao };
