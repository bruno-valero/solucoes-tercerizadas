/**
 * Portas da camada de aplicação: o que os casos de uso precisam do mundo de fora, sem saber que
 * é HTTP. Os adaptadores (`adaptadores/`) as implementam; os testes podem trocá-las por um falso.
 */
import type { PedidoReconciliacaoApi } from "@rotacerta/contratos/api";

/** Pede ao coletor uma varredura de reconciliação (a porta só grava o pedido). */
export interface PortaDeReconciliacao {
  pedir(): Promise<PedidoReconciliacaoApi>;
}
