/** Peças visuais pequenas, usadas em mais de uma página. */
import { rotuloStatus, statusConhecido } from "./formato.ts";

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
