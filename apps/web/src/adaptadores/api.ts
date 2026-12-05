/** Cliente da nossa API. Toda resposta passa pelo schema compartilhado de `@rotacerta/contratos/api`. */
import {
  EntregaDetalheApi,
  ErroApiResposta,
  ListaEntregasApi,
  PainelApi,
  PedidoAtualizacaoApi,
  PedidoReconciliacaoApi,
  SincronizacaoApi,
  StatusApi,
  type ParametrosListaApi,
} from "@rotacerta/contratos/api";

export class ErroDaApi extends Error {
  status: number;
  constructor(status: number, mensagem: string) {
    super(mensagem);
    this.status = status;
  }
}

async function pedir<T>(url: string, schema: { parse(dado: unknown): T }, init?: RequestInit): Promise<T> {
  let resposta: Response;
  try {
    resposta = await fetch(url, init);
  } catch {
    throw new ErroDaApi(0, "Não foi possível falar com a API.");
  }
  const corpo: unknown = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    const erro = ErroApiResposta.safeParse(corpo);
    throw new ErroDaApi(resposta.status, erro.success ? erro.data.mensagem : `Erro ${resposta.status}`);
  }
  return schema.parse(corpo);
}

/** Parâmetros da lista como a interface os guarda na URL. */
export interface FiltrosLista {
  pagina: number;
  status: string;
  recorte: NonNullable<ParametrosListaApi["recorte"]> | "";
  uf: string;
  desde: string;
  busca: string;
  ordenar: NonNullable<ParametrosListaApi["ordenar"]>;
  ausentes: boolean;
}

export const listarEntregas = (f: FiltrosLista) => {
  const q = new URLSearchParams({ pagina: String(f.pagina), por_pagina: "20", ordenar: f.ordenar });
  if (f.status) q.set("status", f.status);
  if (f.recorte) q.set("recorte", f.recorte);
  if (f.uf) q.set("uf_destino", f.uf);
  if (f.desde) q.set("atualizado_desde", f.desde);
  if (f.busca) q.set("busca", f.busca);
  if (f.ausentes) q.set("incluir_ausentes", "true");
  return pedir(`/api/entregas?${q}`, ListaEntregasApi);
};

export const buscarEntrega = (codigo: string) => pedir(`/api/entregas/${encodeURIComponent(codigo)}`, EntregaDetalheApi);

/** `Content-Type: application/json` é exigido pela API (obriga o navegador a um preflight em pedidos de outra origem). */
export const pedirAtualizacao = (codigo: string) =>
  pedir(`/api/entregas/${encodeURIComponent(codigo)}/atualizar`, PedidoAtualizacaoApi, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });

/** Pede uma varredura de reconciliação; o coletor a começa no próximo passo (a API só grava o pedido). */
export const pedirReconciliacao = () =>
  pedir("/api/reconciliar", PedidoReconciliacaoApi, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });

export const buscarStatus = (incluirAusentes: boolean) => pedir(`/api/status${incluirAusentes ? "?incluir_ausentes=true" : ""}`, StatusApi);

export const buscarSincronizacao = () => pedir("/api/sincronizacao", SincronizacaoApi);

export const buscarPainel = () => pedir("/api/painel", PainelApi);
