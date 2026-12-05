import type { ComponentProps } from "react";
import { Tooltip } from "./Tooltip.tsx";

type Props = ComponentProps<typeof Tooltip> & { avisos: readonly string[] };

export function TooltipDeSincronizacao({ avisos, conteudo, ...props }: Props) {
  return (
    <Tooltip
      {...props}
      conteudo={(
        <>
          {conteudo}
          {avisos.length > 0 && (
            <span className="tooltip-falhas">
              {avisos.map((aviso) => <span key={aviso}>{aviso}</span>)}
            </span>
          )}
        </>
      )}
    />
  );
}
