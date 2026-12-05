import { ErroDaApi } from "../api.ts";
import { Detalhe } from "../Detalhe.tsx";
import { Lista } from "../Lista.tsx";
import { Sincronizacao } from "../Sincronizacao.tsx";
import { useAgora, useSincronizacao } from "../consultas.ts";
import { haQuanto } from "../formato.ts";
import { navegar, paginaDe, useHref } from "../navegacao.ts";
import { FaixaDoPortal } from "./FaixaDoPortal.tsx";

const MODO_CLASSE: Record<string, string> = { operando: "ok", carga: "info", iniciando: "neutro", espera: "alerta", parado: "erro" };

export function App() {
  const href = useHref();
  const pagina = paginaDe(href);
  return (
    <>
      <header className="topo">
        <div className="topo-conteudo">
          <a
            className="marca-app"
            href="/"
            onClick={(ev) => {
              ev.preventDefault();
              navegar("/");
            }}
          >
            RotaCerta Sync
          </a>
          <nav className="menu" aria-label="Principal">
            <a
              href="/"
              className={pagina.tipo !== "sincronizacao" ? "ativo" : undefined}
              onClick={(ev) => {
                ev.preventDefault();
                navegar("/");
              }}
            >
              Entregas
            </a>
            <a
              href="/#sincronizacao"
              className={pagina.tipo === "sincronizacao" ? "ativo" : undefined}
              onClick={(ev) => {
                ev.preventDefault();
                navegar("/#sincronizacao");
              }}
            >
              Sincronização
            </a>
          </nav>
          <EstadoDoColetor />
        </div>
      </header>
      <FaixaDoPortal />
      <main className="conteudo">
        {pagina.tipo === "lista" && <Lista />}
        {pagina.tipo === "detalhe" && <Detalhe key={pagina.codigo} codigo={pagina.codigo} />}
        {pagina.tipo === "sincronizacao" && <Sincronizacao />}
      </main>
    </>
  );
}

/** Resumo do coletor no topo, em todas as páginas: modo e há quanto tempo foi o último ciclo. */
function EstadoDoColetor() {
  const { data, isError, error } = useSincronizacao();
  const agora = useAgora();
  if (isError && !data) {
    // Distingue API fora do ar, banco indisponível (a API responde 503) e erro do servidor.
    const status = error instanceof ErroDaApi ? error.status : 0;
    const texto = status === 0 ? "API fora do ar" : status === 503 ? "Banco indisponível" : `Erro no servidor (${status})`;
    return <span className="pilula pilula-erro">{texto}</span>;
  }
  if (!data) return <span className="discreto">…</span>;
  const modo = data.coletor.modo;
  return (
    <span className="estado-coletor" title="Estado do coletor (página Sincronização)">
      <span className={`pilula pilula-${modo ? (MODO_CLASSE[modo] ?? "neutro") : "neutro"}`}>{modo ? `Coletor: ${modo}` : "Coletor: sem estado"}</span>
      {data.incremental.ultimo_ciclo_em && <span className="discreto"> ciclo {haQuanto(data.incremental.ultimo_ciclo_em, agora)}</span>}
    </span>
  );
}
