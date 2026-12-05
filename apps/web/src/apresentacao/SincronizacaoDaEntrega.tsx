import type { EntregaItem } from "@rotacerta/contratos/api";
import { haQuanto } from "../formato.ts";
import { situacaoHistorico } from "../logica.ts";
import { OrigemDoDado } from "./OrigemDoDado.tsx";
import { TooltipDeSincronizacao } from "./TooltipDeSincronizacao.tsx";

type DadosSincronizacao = Pick<EntregaItem,
  "codigo_rastreio" | "atualizado_em" | "sincronizado_em" | "historico_pendente" | "estado_fila_historico"
>;

export function SincronizacaoDaEntrega({ entrega, agora, avisos }: {
  entrega: DadosSincronizacao;
  agora: number;
  avisos: readonly string[];
}) {
  const { atualizado_em, sincronizado_em, historico_pendente, estado_fila_historico } = entrega;
  const idade = atualizado_em ? haQuanto(atualizado_em, agora, "longo") : "—";
  const rotulo = `Sincronização da entrega ${entrega.codigo_rastreio}`;
  const historicoEsgotado = historico_pendente && estado_fila_historico === "esgotada";
  return (
    <TooltipDeSincronizacao
      avisos={avisos}
      rotulo={atualizado_em ? `${rotulo}, atualizada ${idade}` : rotulo}
      classe="tempo-relativo"
      alinhamento="fim"
      posicao="acima"
      seletorHover="tr"
      conteudo={(
        <>
          <strong>Sincronização</strong>
          <span className={historicoEsgotado ? "tooltip-falha" : undefined}>
            Histórico · {situacaoHistorico(historico_pendente, estado_fila_historico)}
          </span>
          <span className="sincronizacao-tooltip-linha">
            <OrigemDoDado origem="portal" />
            {atualizado_em ? <time dateTime={atualizado_em}>{idade}</time> : <span>Sem data</span>}
          </span>
          <span className="sincronizacao-tooltip-linha">
            <OrigemDoDado origem="base" />
            <time dateTime={sincronizado_em}>{haQuanto(sincronizado_em, agora, "longo")}</time>
          </span>
        </>
      )}
    >
      {atualizado_em ? <time dateTime={atualizado_em}>{idade}</time> : idade}
    </TooltipDeSincronizacao>
  );
}
