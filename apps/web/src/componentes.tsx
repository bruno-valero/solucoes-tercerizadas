/** Peças visuais pequenas, usadas em mais de uma página. */
import { rotuloStatus, statusConhecido } from "./formato.ts";
import type { FiltrosLista } from "./adaptadores/api.ts";
import { abrirLista, hrefDaLista, hrefDoDetalhe, navegar, type CaminhoDaLista } from "./navegacao.ts";

export function LinkRastreio({ codigo, caminho }: { codigo: string; caminho?: CaminhoDaLista }) {
  const href = hrefDoDetalhe(codigo, caminho);
  return (
    <a
      className="codigo codigo-link"
      href={href}
      onClick={(evento) => {
        evento.stopPropagation();
        if (evento.ctrlKey || evento.metaKey || evento.altKey || evento.shiftKey) return;
        evento.preventDefault();
        navegar(href);
      }}
    >
      {codigo}
    </a>
  );
}

export function LinkDaLista({ filtros = {}, caminho, children }: {
  filtros?: Partial<FiltrosLista>;
  caminho?: CaminhoDaLista;
  children: React.ReactNode;
}) {
  return (
    <a
      href={hrefDaLista(filtros, caminho)}
      onClick={(evento) => {
        if (evento.ctrlKey || evento.metaKey || evento.altKey || evento.shiftKey) return;
        evento.preventDefault();
        abrirLista(filtros, caminho);
      }}
    >
      {children}
    </a>
  );
}

export function LinhaComDetalhe({ codigo, caminho, classe, children }: {
  codigo: string;
  caminho?: CaminhoDaLista;
  classe?: string;
  children: React.ReactNode;
}) {
  const abrir = () => navegar(hrefDoDetalhe(codigo, caminho));
  return (
    <tr
      className={classe ? `linha-clicavel ${classe}` : "linha-clicavel"}
      onClick={(evento) => {
        if (evento.target instanceof Element && evento.target.closest("a, button, [role=tooltip]")) return;
        abrir();
      }}
      onKeyDown={(evento) => {
        if (evento.key === "Enter" && evento.target === evento.currentTarget) abrir();
      }}
      tabIndex={0}
    >
      {children}
    </tr>
  );
}

/** Selo do status: rótulo amigável; status desconhecido aparece literal, com destaque discreto. */
export function SeloStatus({ status }: { status: string | null }) {
  if (status === null) return <span className="selo selo-neutro">sem status</span>;
  const conhecido = statusConhecido(status);
  return (
    <span
      className={`selo ${conhecido ? `status-${status}` : "selo-desconhecido"}`}
      title={conhecido ? status : `Status novo do portal: ${status}`}
    >
      {rotuloStatus(status)}
    </span>
  );
}

export function Aviso({ tipo, children }: { tipo: "info" | "alerta" | "erro"; children: React.ReactNode }) {
  return (
    <div className={`aviso aviso-${tipo}`} role={tipo === "erro" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Carregando({ texto = "Carregando…" }: { texto?: string }) {
  return <p className="carregando">{texto}</p>;
}
