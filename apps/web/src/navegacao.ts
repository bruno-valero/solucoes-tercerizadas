/**
 * Navegação mínima, sem roteador: o estado vive na URL.
 * - `?entrega=CODIGO` abre o detalhe;
 * - `#sincronizacao` abre a página de sincronização;
 * - `?pagina=&status=&busca=&ordenar=&ausentes=1` guardam a lista (voltar do detalhe não os perde).
 */
import { useSyncExternalStore } from "react";
import type { FiltrosLista } from "./api.ts";

const EVENTO = "rc:navegar";

function assinar(aviso: () => void): () => void {
  window.addEventListener("popstate", aviso);
  window.addEventListener("hashchange", aviso);
  window.addEventListener(EVENTO, aviso);
  return () => {
    window.removeEventListener("popstate", aviso);
    window.removeEventListener("hashchange", aviso);
    window.removeEventListener(EVENTO, aviso);
  };
}

const lerHref = () => location.pathname + location.search + location.hash;

/** Re-renderiza quando a URL muda e devolve a URL atual (caminho + query + hash). */
export function useHref(): string {
  return useSyncExternalStore(assinar, lerHref, () => "/");
}

/** Vai para outra URL do app. `substituir` troca a entrada do histórico em vez de empilhar. */
export function navegar(href: string, substituir = false): void {
  if (href === lerHref()) return;
  if (substituir) history.replaceState({ interna: true }, "", href);
  else history.pushState({ interna: true }, "", href);
  window.dispatchEvent(new Event(EVENTO));
}

/** Volta ao histórico se a entrada anterior é do app; senão vai para `padrao`. */
export function voltar(padrao = "/"): void {
  if ((history.state as { interna?: boolean } | null)?.interna) history.back();
  else navegar(padrao);
}

export type Pagina = { tipo: "lista" } | { tipo: "detalhe"; codigo: string } | { tipo: "sincronizacao" };

export function paginaDe(href: string): Pagina {
  const url = new URL(href, "http://app");
  if (url.hash === "#sincronizacao") return { tipo: "sincronizacao" };
  const codigo = url.searchParams.get("entrega");
  if (codigo) return { tipo: "detalhe", codigo };
  return { tipo: "lista" };
}

const ORDENACOES: FiltrosLista["ordenar"][] = ["-criado_em", "-atualizado_em", "atualizado_em"];

export function filtrosDe(href: string): FiltrosLista {
  const q = new URL(href, "http://app").searchParams;
  const pagina = Number(q.get("pagina"));
  const ordenar = q.get("ordenar") as FiltrosLista["ordenar"];
  return {
    pagina: Number.isInteger(pagina) && pagina >= 1 ? pagina : 1,
    status: q.get("status") ?? "",
    busca: q.get("busca") ?? "",
    ordenar: ORDENACOES.includes(ordenar) ? ordenar : "-criado_em",
    ausentes: q.get("ausentes") === "1",
  };
}

export function hrefDaLista(f: FiltrosLista): string {
  const q = new URLSearchParams();
  if (f.pagina > 1) q.set("pagina", String(f.pagina));
  if (f.status) q.set("status", f.status);
  if (f.busca) q.set("busca", f.busca);
  if (f.ordenar !== "-criado_em") q.set("ordenar", f.ordenar);
  if (f.ausentes) q.set("ausentes", "1");
  const texto = q.toString();
  return texto ? `/?${texto}` : "/";
}

export const hrefDoDetalhe = (codigo: string) => `/?entrega=${encodeURIComponent(codigo)}`;
