import type { PainelApi } from "@rotacerta/contratos/api";
import type { frescorDaLista } from "../dominio/avisosPortal.ts";
import { formatarInteiro, haQuanto } from "../formato.ts";
import { abrirLista } from "../navegacao.ts";
import { TooltipDeSincronizacao } from "./TooltipDeSincronizacao.tsx";

// Grade esquemática de seis colunas. A lista segue a ordem visual para a navegação por Tab.
const UFS = [
  ["RR", "Roraima", 2, 1], ["AP", "Amapá", 4, 1],
  ["AM", "Amazonas", 1, 2], ["PA", "Pará", 3, 2], ["MA", "Maranhão", 4, 2], ["PI", "Piauí", 5, 2], ["CE", "Ceará", 6, 2],
  ["AC", "Acre", 1, 3], ["RO", "Rondônia", 2, 3], ["MT", "Mato Grosso", 3, 3], ["TO", "Tocantins", 4, 3], ["BA", "Bahia", 5, 3], ["RN", "Rio Grande do Norte", 6, 3],
  ["MS", "Mato Grosso do Sul", 2, 4], ["GO", "Goiás", 3, 4], ["DF", "Distrito Federal", 4, 4], ["PE", "Pernambuco", 5, 4], ["PB", "Paraíba", 6, 4],
  ["MG", "Minas Gerais", 4, 5], ["SE", "Sergipe", 5, 5], ["AL", "Alagoas", 6, 5],
  ["SP", "São Paulo", 3, 6], ["ES", "Espírito Santo", 5, 6],
  ["PR", "Paraná", 2, 7], ["SC", "Santa Catarina", 3, 7], ["RJ", "Rio de Janeiro", 4, 7],
  ["RS", "Rio Grande do Sul", 2, 8],
] as const;

export function MapaDoPainel({ dados, semUf, agora, frescor, avisos }: {
  dados: PainelApi["por_uf"];
  semUf: number;
  agora: number;
  frescor: ReturnType<typeof frescorDaLista>;
  avisos: readonly string[];
}) {
  const porUf = new Map(dados.map((uf) => [uf.uf, uf]));
  const maximo = Math.max(1, ...dados.map((uf) => uf.em_transito));
  return (
    <section className="painel-bloco painel-mapa" aria-labelledby="painel-titulo-mapa">
      <h2 id="painel-titulo-mapa">Em trânsito por UF de destino</h2>
      <div className="painel-grade-uf">
        {UFS.map(([uf, nome, coluna, linha]) => {
          const dado = porUf.get(uf);
          const total = dado?.em_transito ?? 0;
          const mudanca = dado?.ultima_mudanca_em;
          const nivel = total === 0 ? 0 : Math.ceil((total / maximo) * 4);
          return (
            <div key={uf} style={{ gridColumn: coluna, gridRow: linha }}>
              <TooltipDeSincronizacao
                avisos={avisos}
                rotulo={`${nome} (${uf}), ver entregas em trânsito`}
                onAcionar={() => abrirLista({ recorte: "em_transito", uf })}
                classe={`painel-uf painel-uf-nivel-${nivel}`}
                alinhamento={coluna === 1 ? "inicio" : coluna === 6 ? "fim" : "centro"}
                conteudo={(
                  <>
                    <strong>{nome}</strong>
                    <span>{formatarInteiro(total)} em trânsito</span>
                    {mudanca ? (
                      <span className="tooltip-secundario tooltip-linha-tempo">
                        <span>Última mudança</span>
                        <time dateTime={mudanca}>{haQuanto(mudanca, agora, "longo")}</time>
                      </span>
                    ) : <span className="tooltip-secundario">Sem mudança registrada</span>}
                    {frescor === "atrasado" && avisos.length === 0 && <span className="tooltip-secundario">Dados podem estar desatualizados</span>}
                    {frescor === "desconhecido" && <span className="tooltip-secundario">Atualização não confirmada</span>}
                    {frescor === "sem-consulta-recente" && <span className="tooltip-secundario">Sem consulta recente à lista</span>}
                    {frescor === "carga" && <span className="tooltip-secundario">Carga inicial em andamento</span>}
                  </>
                )}
              >
                <strong>{uf}</strong>
                <span>{formatarInteiro(total)}</span>
              </TooltipDeSincronizacao>
            </div>
          );
        })}
      </div>
      <div className="painel-rodape-mapa">
        {semUf > 0 && <p className="painel-auxiliar">{formatarInteiro(semUf)} em trânsito sem UF identificada</p>}
        <div className="painel-legenda-mapa">
          <span>Menor volume</span>
          <span className="painel-escala-uf" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((nivel) => <i key={nivel} className={`painel-uf-nivel-${nivel}`} />)}
          </span>
          <span>Maior volume</span>
        </div>
      </div>
    </section>
  );
}
