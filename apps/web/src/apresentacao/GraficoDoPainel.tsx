import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { PainelApi } from "@rotacerta/contratos/api";
import { escalaDeContagens } from "../dominio/painel.ts";
import { dataCivilSaoPaulo, formatarData, formatarInteiro } from "../formato.ts";
import { TooltipDeSincronizacao } from "./TooltipDeSincronizacao.tsx";

const LARGURA = 560;
const ALTURA = 154;
const MARGEM_EIXO = 8;
// "Despachadas" é o que o portal chama assim: o bundle desenha o campo `criadas` do painel
// (`dataKey:"criadas", name:"Despachadas"`), ou seja, a data de registro da entrega. Vem da lista,
// então bate com o portal desde o primeiro minuto da carga (não depende dos históricos).
const SERIES = [
  { chave: "criadas", rotulo: "Despachadas" },
  { chave: "entregues", rotulo: "Entregues" },
] as const;

function diaCurto(iso: string) {
  return formatarData(iso).slice(0, 5);
}

export function GraficoDoPainel({ dados, agora, avisos }: {
  dados: PainelApi["por_dia"];
  agora: number;
  avisos: readonly string[];
}) {
  const [selecionado, selecionar] = useState<string | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const focoNoPlot = useRef(false);
  const ultimo = dados.length - 1;
  const hoje = dataCivilSaoPaulo(agora);
  const indiceSelecionado = dados.findIndex((dia) => dia.dia === selecionado);
  const ativo = indiceSelecionado >= 0 ? indiceSelecionado : ultimo;
  const diaAtivo = dados[ativo];
  const pico = Math.max(0, ...dados.map((dia) => Math.max(dia.criadas, dia.entregues)));
  const { marcas, topo } = escalaDeContagens(pico);
  const zero = ALTURA - MARGEM_EIXO;
  const yDaMarca = (valor: number) => zero - (valor / topo) * (ALTURA - 2 * MARGEM_EIXO);
  const passo = LARGURA / Math.max(1, dados.length);
  const larguraBarra = passo * 0.29;
  const espacoEntreBarras = passo * 0.09;
  useLayoutEffect(() => {
    if (selecionado && indiceSelecionado < 0 && focoNoPlot.current) {
      plot.current?.querySelectorAll("button")[ultimo]?.focus();
    }
  }, [selecionado, indiceSelecionado, ultimo]);

  function navegarDias(evento: KeyboardEvent<HTMLButtonElement>, i: number) {
    let destino: number;
    switch (evento.key) {
      case "ArrowLeft": destino = Math.max(0, i - 1); break;
      case "ArrowRight": destino = Math.min(ultimo, i + 1); break;
      case "Home": destino = 0; break;
      case "End": destino = ultimo; break;
      default: return;
    }
    evento.preventDefault();
    plot.current?.querySelectorAll("button")[destino]?.focus();
  }

  return (
    <section className="painel-bloco painel-grafico" aria-labelledby="painel-titulo-grafico">
      <h2 id="painel-titulo-grafico">Despachadas e entregues nos últimos 14 dias</h2>
      <div className="painel-visual-grafico">
        <div className="painel-eixo-y" aria-hidden="true">
          {marcas.map((valor) => (
            <span key={valor} style={{ top: `${yDaMarca(valor) * 100 / ALTURA}%` }}>{formatarInteiro(valor)}</span>
          ))}
        </div>
        <div
          className="painel-plot"
          ref={plot}
          role="group"
          aria-label="Valores por dia. Use as setas esquerda e direita para mudar de dia."
          onFocusCapture={() => { focoNoPlot.current = true; }}
          onBlurCapture={(evento) => {
            if (!evento.currentTarget.contains(evento.relatedTarget)) focoNoPlot.current = false;
          }}
        >
          <svg viewBox={`0 0 ${LARGURA} ${ALTURA}`} preserveAspectRatio="none" aria-hidden="true">
            {marcas.map((valor) => {
              const y = yDaMarca(valor);
              return <line key={valor} x1="0" x2={LARGURA} y1={y} y2={y} className="painel-linha-grade" />;
            })}
            {dados.map((dia, i) => (
              <g key={dia.dia}>
                {SERIES.map(({ chave }, serie) => {
                  const y = yDaMarca(dia[chave]);
                  const x = (i + 0.5) * passo - larguraBarra - espacoEntreBarras / 2
                    + serie * (larguraBarra + espacoEntreBarras);
                  return (
                    <rect
                      key={chave}
                      className={`painel-barra-grafico painel-serie-${chave}`}
                      x={x}
                      y={y}
                      width={larguraBarra}
                      height={zero - y}
                      rx={2}
                    />
                  );
                })}
              </g>
            ))}
          </svg>
          <div className="painel-dias">
            {dados.map((dia, i) => (
              <TooltipDeSincronizacao
                avisos={avisos}
                key={dia.dia}
                rotulo={dia.dia === hoje ? `Hoje, ${formatarData(dia.dia)}, parcial` : formatarData(dia.dia)}
                classe="painel-dia"
                posicao="acima"
                tabIndex={ativo === i ? 0 : -1}
                onKeyDown={(evento) => navegarDias(evento, i)}
                onFocus={() => selecionar(dia.dia)}
                conteudo={(
                  <span className="painel-tooltip-grafico">
                    <strong className="painel-tooltip-titulo painel-tooltip-grafico-data">{formatarData(dia.dia)}</strong>
                    {dia.dia === hoje && <span className="tooltip-secundario">Hoje · parcial</span>}
                    {SERIES.map(({ chave, rotulo }) => (
                      <span className={`painel-tooltip-grafico-serie painel-serie-${chave}`} key={chave}>
                        <span className="painel-marcador-serie">{rotulo}</span>
                        <strong>{formatarInteiro(dia[chave])}</strong>
                      </span>
                    ))}
                  </span>
                )}
              />
            ))}
          </div>
        </div>
        <div className="painel-eixo-x" aria-hidden="true">
          {dados.map((dia, i) => (i === 0 || i === 4 || i === 8 || i === ultimo) && (
            <span key={dia.dia} style={{ gridColumn: i + 1 }}>{dia.dia === hoje ? "Hoje" : diaCurto(dia.dia)}</span>
          ))}
        </div>
      </div>
      <div className="painel-legenda-grafico" role="group" aria-label="Legenda do gráfico">
        {SERIES.map(({ chave, rotulo }) => (
          <span className={`painel-marcador-serie painel-serie-${chave}`} key={chave}>{rotulo}</span>
        ))}
      </div>
      {diaAtivo && (
        <div className="painel-grafico-controles" aria-label="Consultar dia do gráfico" role="group">
          <button type="button" aria-label="Dia anterior" disabled={ativo === 0} onClick={() => selecionar(dados[ativo - 1].dia)}>←</button>
          <output>
            <strong>{diaAtivo.dia === hoje ? "Hoje · parcial" : formatarData(diaAtivo.dia)}</strong>
            <span>{formatarInteiro(diaAtivo.criadas)} despachadas · {formatarInteiro(diaAtivo.entregues)} entregues</span>
          </output>
          <button type="button" aria-label="Próximo dia" disabled={ativo === ultimo} onClick={() => selecionar(dados[ativo + 1].dia)}>→</button>
        </div>
      )}
    </section>
  );
}
