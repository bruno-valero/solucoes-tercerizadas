import { Tooltip } from "./Tooltip.tsx";

export type TomDaSincronizacao = "neutro" | "info" | "ok" | "alerta" | "erro";

export interface EstadoDaSincronizacao {
  rotulo: string;
  tom: TomDaSincronizacao;
  explicacao: string;
}

export function AjudaDaSincronizacao({ rotulo, explicacao }: { rotulo: string; explicacao: string }) {
  return (
    <span className="sinc-com-ajuda">
      <span>{rotulo}</span>
      <Tooltip classe="sinc-ajuda" rotulo={`Sobre ${rotulo.toLocaleLowerCase("pt-BR")}`} conteudo={explicacao}>
        <span aria-hidden="true">?</span>
      </Tooltip>
    </span>
  );
}

export function SeloDeSincronizacao({ estado }: { estado: EstadoDaSincronizacao }) {
  return (
    <span className="sinc-estado">
      <Tooltip classe={`sinc-selo pilula-${estado.tom}`} rotulo={estado.rotulo} conteudo={estado.explicacao}>
        {estado.rotulo}
      </Tooltip>
    </span>
  );
}
