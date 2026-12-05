import type { SincronizacaoApi } from "@rotacerta/contratos/api";
import { LinkRastreio } from "../componentes.tsx";
import { formatarInteiro } from "../formato.ts";
import { AjudaDaSincronizacao, type TomDaSincronizacao } from "./AjudaDaSincronizacao.tsx";

const ROTULO_PRIORIDADE = new Map<number, string>([
  [0, "Pedido pela interface"],
  [1, "Mudança vista pelo incremental"],
  [2, "Carga inicial, entrega em andamento"],
  [3, "Carga inicial, entrega finalizada"],
  [4, "Divergência na reconciliação"],
]);

export function HistoricosDaSincronizacao({ pendentes, fila }: { pendentes: number; fila: SincronizacaoApi["fila"] }) {
  return (
    <section className="cartao sinc-historicos" aria-labelledby="sinc-titulo-historicos">
      <h2 id="sinc-titulo-historicos">Históricos de entrega</h2>
      <dl className="sinc-metricas">
        <Metrica
          rotulo="Históricos pendentes" total={pendentes} tom={pendentes > 0 ? "info" : "neutro"}
          explicacao="Entregas cujo histórico ainda precisa ser buscado ou atualizado. A contagem considera as entregas que aparecem no portal."
        />
        <Metrica
          rotulo="Pedidos na fila" total={fila.pendentes} tom={fila.pendentes > 0 ? "info" : "neutro"}
          explicacao="Consultas de detalhe que o coletor precisa atender, incluindo as que aguardam nova tentativa."
        />
        <Metrica
          rotulo="Tentativas esgotadas" total={fila.esgotadas} tom={fila.esgotadas > 0 ? "erro" : "neutro"}
          explicacao="Pedidos que chegaram ao limite de tentativas. Use a lista abaixo para consultar a entrega e o último erro."
        />
      </dl>
      {fila.esgotadas_itens.length > 0 && (
        <details className="sinc-expansivel sinc-esgotadas">
          <summary>Ver pedidos com tentativas esgotadas</summary>
          {fila.esgotadas > fila.esgotadas_itens.length && (
            <p className="discreto">Exibindo os {formatarInteiro(fila.esgotadas_itens.length)} pedidos mais recentes.</p>
          )}
          <ul className="sinc-lista-esgotadas">
            {fila.esgotadas_itens.map((pedido) => (
              <li key={pedido.codigo_rastreio}>
                <LinkRastreio codigo={pedido.codigo_rastreio} />
                <span>{formatarInteiro(pedido.tentativas)} {pedido.tentativas === 1 ? "tentativa" : "tentativas"}</span>
                {pedido.ultimo_erro && <p>{pedido.ultimo_erro}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {fila.por_prioridade.length === 0 ? <p className="sinc-estado-vazio">Fila vazia.</p> : (
        <div className="sinc-fila">
          <h3><AjudaDaSincronizacao rotulo="Fila por prioridade" explicacao="Números menores são atendidos primeiro. Abrir uma entrega com histórico pendente prioriza o pedido dela." /></h3>
          <div className="tabela-envoltorio">
            <table className="tabela tabela-simples sinc-tabela-prioridades">
              <thead>
                <tr>
                  <th scope="col">Prioridade</th>
                  <th scope="col" className="num">Pendentes</th>
                  <th scope="col" className="num">Esgotadas</th>
                </tr>
              </thead>
              <tbody>
                {fila.por_prioridade.map((p) => (
                  <tr key={p.prioridade}>
                    <td><span className="sinc-prioridade">{p.prioridade}</span>{ROTULO_PRIORIDADE.get(p.prioridade) ?? "Prioridade informada"}</td>
                    <td className="num">{formatarInteiro(p.pendentes)}</td>
                    <td className={p.esgotadas > 0 ? "num sinc-numero-erro" : "num"}>{formatarInteiro(p.esgotadas)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function Metrica({ rotulo, total, tom, explicacao }: { rotulo: string; total: number; tom: TomDaSincronizacao; explicacao: string }) {
  return (
    <div data-tom={tom}>
      <dt><AjudaDaSincronizacao rotulo={rotulo} explicacao={explicacao} /></dt>
      <dd>{formatarInteiro(total)}</dd>
    </div>
  );
}
