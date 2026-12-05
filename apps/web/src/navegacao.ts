/**
 * Navegação mínima, sem roteador: o estado vive na URL.
 * - `?entrega=CODIGO` abre o detalhe;
 * - `/` abre o Painel, com os atalhos antigos por hash ainda aceitos;
 * - Filtros e paginação da lista ficam na query string.
 */
import { ParametrosListaApi } from "@rotacerta/contratos/api";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { FiltrosLista } from "./adaptadores/api.ts";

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

export const CAMINHO_ENTREGAS = "/entregas";
export const CAMINHO_OCORRENCIAS = "/ocorrencias";
export const CAMINHO_SINCRONIZACAO = "/sincronizacao";
export type CaminhoDaLista = typeof CAMINHO_ENTREGAS | typeof CAMINHO_OCORRENCIAS;

const PARAMETROS_LISTA = ["pagina", "status", "recorte", "uf", "desde", "busca", "ordenar", "ausentes"];

export type Pagina =
  | { tipo: "lista"; caminho: CaminhoDaLista }
  | { tipo: "detalhe"; caminho: CaminhoDaLista; codigo: string }
  | { tipo: "sincronizacao" }
  | { tipo: "painel" };

function caminhoDaLista(url: URL): CaminhoDaLista {
  return url.pathname.replace(/\/$/, "") === CAMINHO_OCORRENCIAS ? CAMINHO_OCORRENCIAS : CAMINHO_ENTREGAS;
}

export function paginaDe(href: string): Pagina {
  const url = new URL(href, "http://app");
  const caminhoAtual = url.pathname.replace(/\/$/, "");
  if (url.hash === "#painel") return { tipo: "painel" };
  if (url.hash === "#sincronizacao" || caminhoAtual === CAMINHO_SINCRONIZACAO) return { tipo: "sincronizacao" };
  const caminho = caminhoDaLista(url);
  const codigo = url.searchParams.get("entrega");
  if (codigo) return { tipo: "detalhe", codigo, caminho };
  const listaAntiga = caminhoAtual === "" && PARAMETROS_LISTA.some((chave) => url.searchParams.has(chave));
  if (caminhoAtual === caminho || listaAntiga) return { tipo: "lista", caminho };
  return { tipo: "painel" };
}

export function filtrosDe(href: string): FiltrosLista {
  const url = new URL(href, "http://app");
  const q = url.searchParams;
  const ocorrencias = caminhoDaLista(url) === CAMINHO_OCORRENCIAS;
  const { pagina, status, recorte, uf_destino, atualizado_desde, busca, ordenar } = ParametrosListaApi.shape;
  const recorteValidado = ocorrencias ? "" : recorte.catch(undefined).parse(q.get("recorte") ?? undefined) ?? "";
  const statusValidado = status.catch(undefined).parse(q.get("status") ?? undefined) ?? "";
  return {
    pagina: pagina.catch(1).parse(q.get("pagina") ?? undefined),
    status: ocorrencias ? "ocorrencia" : recorteValidado ? "" : statusValidado,
    recorte: recorteValidado,
    uf: uf_destino.catch(undefined).parse(q.get("uf") ?? undefined) ?? "",
    desde: atualizado_desde.catch(undefined).parse(q.get("desde") ?? undefined) ?? "",
    busca: busca.catch(undefined).parse(q.get("busca") ?? undefined) ?? "",
    ordenar: ordenar.catch("-criado_em").parse(q.get("ordenar") ?? undefined),
    ausentes: q.get("ausentes") === "1",
  };
}

export function hrefDaLista(f: Partial<FiltrosLista>, caminho: CaminhoDaLista = CAMINHO_ENTREGAS): string {
  const q = new URLSearchParams();
  if ((f.pagina ?? 1) > 1) q.set("pagina", String(f.pagina));
  if (caminho === CAMINHO_ENTREGAS) {
    if (f.recorte) q.set("recorte", f.recorte);
    else if (f.status) q.set("status", f.status);
  }
  if (f.uf) q.set("uf", f.uf);
  if (f.desde) q.set("desde", f.desde);
  if (f.busca) q.set("busca", f.busca);
  if (f.ordenar && f.ordenar !== "-criado_em") q.set("ordenar", f.ordenar);
  if (f.ausentes) q.set("ausentes", "1");
  const texto = q.toString();
  return texto ? `${caminho}?${texto}` : caminho;
}

/** A lista e o formulário leem os mesmos filtros e escrevem na URL da página ativa. */
export function useFiltrosDaLista(caminho: CaminhoDaLista) {
  const href = useHref();
  const filtros = useMemo(() => filtrosDe(href), [href]);
  const definir = useCallback((f: Partial<FiltrosLista>, substituir = false) => {
    navegar(hrefDaLista(f, caminho), substituir);
  }, [caminho]);
  return { filtros, definir };
}

/** Navegação a partir dos recortes do painel. */
export function abrirLista(filtros: Partial<FiltrosLista>, caminho?: CaminhoDaLista) {
  navegar(hrefDaLista(filtros, caminho));
  window.scrollTo(0, 0);
}

export const hrefDoDetalhe = (codigo: string, caminho: CaminhoDaLista = CAMINHO_ENTREGAS) => `${caminho}?entrega=${encodeURIComponent(codigo)}`;
