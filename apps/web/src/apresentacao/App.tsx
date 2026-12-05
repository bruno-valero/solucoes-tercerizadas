import type { MouseEvent } from "react";
import { ErroDaApi } from "../adaptadores/api.ts";
import { Detalhe } from "../Detalhe.tsx";
import { Lista } from "../Lista.tsx";
import { Sincronizacao } from "./Sincronizacao.tsx";
import { useAgora, useSincronizacao } from "../consultas.ts";
import { avisoGlobalDaSincronizacao } from "../dominio/avisosPortal.ts";
import { haQuanto } from "../formato.ts";
import { CAMINHO_ENTREGAS, CAMINHO_OCORRENCIAS, CAMINHO_SINCRONIZACAO, navegar, paginaDe, useHref } from "../navegacao.ts";
import { FaixaDoPortal } from "./FaixaDoPortal.tsx";
import { Painel } from "./Painel.tsx";
import { Tooltip } from "./Tooltip.tsx";

const MODO_CLASSE: Record<string, string> = { operando: "ok", carga: "info", iniciando: "neutro", espera: "alerta", parado: "erro" };

function abrirPagina(evento: MouseEvent<HTMLAnchorElement>) {
  if (evento.ctrlKey || evento.metaKey || evento.altKey || evento.shiftKey) return;
  evento.preventDefault();
  const { pathname, search, hash } = evento.currentTarget;
  navegar(pathname + search + hash);
  window.scrollTo(0, 0);
}

export function App() {
  const href = useHref();
  const pagina = paginaDe(href);
  const caminhoLista = "caminho" in pagina ? pagina.caminho : null;
  return (
    <>
      <header className="topo">
        <div className="topo-conteudo">
          <a
            className="marca-app"
            href="/"
            onClick={abrirPagina}
          >
            <img src="/rotacerta-sync.svg" width="32" height="32" alt="" />
            <span>RotaCerta <span className="marca-app-sync">Sync</span></span>
          </a>
          <nav className="menu" aria-label="Principal">
            <a
              href="/"
              className={pagina.tipo === "painel" ? "ativo" : undefined}
              aria-current={pagina.tipo === "painel" ? "page" : undefined}
              onClick={abrirPagina}
            >
              Painel
            </a>
            <a
              href={CAMINHO_ENTREGAS}
              className={caminhoLista === CAMINHO_ENTREGAS ? "ativo" : undefined}
              aria-current={pagina.tipo === "lista" && caminhoLista === CAMINHO_ENTREGAS ? "page" : undefined}
              onClick={abrirPagina}
            >
              Entregas
            </a>
            <a
              href={CAMINHO_OCORRENCIAS}
              className={caminhoLista === CAMINHO_OCORRENCIAS ? "ativo" : undefined}
              aria-current={pagina.tipo === "lista" && caminhoLista === CAMINHO_OCORRENCIAS ? "page" : undefined}
              onClick={abrirPagina}
            >
              Ocorrências
            </a>
            <a
              href={CAMINHO_SINCRONIZACAO}
              className={pagina.tipo === "sincronizacao" ? "ativo" : undefined}
              aria-current={pagina.tipo === "sincronizacao" ? "page" : undefined}
              onClick={abrirPagina}
            >
              Sincronização
            </a>
          </nav>
          <EstadoDoColetor />
        </div>
      </header>
      <FaixaDoPortal />
      <main className="conteudo">
        {pagina.tipo === "lista" && <Lista key={pagina.caminho} caminho={pagina.caminho} />}
        {pagina.tipo === "detalhe" && <Detalhe key={pagina.codigo} codigo={pagina.codigo} caminho={pagina.caminho} />}
        {pagina.tipo === "painel" && <Painel />}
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
  const aviso = avisoGlobalDaSincronizacao(data, agora, isError);
  return (
    <div className="estado-coletor">
      <span className={`pilula pilula-${modo ? (MODO_CLASSE[modo] ?? "neutro") : "neutro"}`}>{modo ? `Coletor: ${modo}` : "Coletor: sem estado"}</span>
      {data.incremental.ultimo_ciclo_em && <span className="discreto">ciclo {haQuanto(data.incremental.ultimo_ciclo_em, agora)}</span>}
      <div className="estado-global" role="status">
        {aviso && (
          <Tooltip classe="estado-global-gatilho" rotulo={aviso.rotulo} conteudo={aviso.explicacao} alinhamento="fim">
            <span className="estado-global-icone" aria-hidden="true">!</span>
            <span>{aviso.rotulo}</span>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
