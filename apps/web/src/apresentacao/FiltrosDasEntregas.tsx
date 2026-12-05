import { useState, type ComponentProps, type FormEvent } from "react";
import type { StatusApi } from "@rotacerta/contratos/api";
import { UFS } from "@rotacerta/contratos/constantes";
import type { FiltrosLista } from "../adaptadores/api.ts";
import { formatarInteiro, ordenarStatus, rotuloStatus } from "../formato.ts";
import { CAMINHO_OCORRENCIAS, filtrosDe, hrefDaLista, useFiltrosDaLista, type CaminhoDaLista } from "../navegacao.ts";
import { FiltroDataHora } from "./FiltroDataHora.tsx";
import "./filtros.css";

const ORDENACOES: { valor: FiltrosLista["ordenar"]; rotulo: string; icone: string }[] = [
  { valor: "-criado_em", rotulo: "Mais recentes primeiro", icone: "relogio" },
  { valor: "-atualizado_em", rotulo: "Atualização recente", icone: "ordem-desc" },
  { valor: "atualizado_em", rotulo: "Atualização antiga", icone: "ordem-asc" },
];

const ICONES_STATUS = new Map([
  ["aguardando_coleta", "relogio"],
  ["coletada", "caixa"],
  ["em_transferencia", "transito"],
  ["em_rota_entrega", "transito"],
  ["ocorrencia", "alerta"],
  ["entregue", "ok"],
  ["devolvida", "retorno"],
  ["cancelada", "cancelada"],
]);

function SelecaoDoFiltro({ icone, ...props }: ComponentProps<"select"> & { icone: string }) {
  return (
    <span className="filtro-selecao" data-icone={icone}>
      <select {...props} />
    </span>
  );
}

export function FiltrosDasEntregas({ caminho, dados }: { caminho: CaminhoDaLista; dados: StatusApi | undefined }) {
  const estado = useFiltrosDaLista(caminho);
  const chave = hrefDaLista({ ...estado.filtros, pagina: 1, ausentes: false }, caminho);
  return <FormularioDosFiltros key={chave} caminho={caminho} dados={dados} {...estado} />;
}

function FormularioDosFiltros({ caminho, filtros, definir, dados }: ReturnType<typeof useFiltrosDaLista> & {
  caminho: CaminhoDaLista;
  dados: StatusApi | undefined;
}) {
  const ocorrencias = caminho === CAMINHO_OCORRENCIAS;
  const [situacao, setSituacao] = useState(
    filtros.recorte ? `recorte:${filtros.recorte}` : filtros.status ? `status:${filtros.status}` : "",
  );
  const temFiltros = hrefDaLista({ ...filtros, pagina: 1 }, caminho) !== hrefDaLista({ ausentes: filtros.ausentes }, caminho);

  function aplicar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const formulario = new FormData(evento.currentTarget);
    const q = new URLSearchParams();
    for (const campo of ["busca", "uf", "desde", "ordenar"]) {
      const valor = String(formulario.get(campo) ?? "");
      if (valor) q.set(campo, valor);
    }
    const [chave, ...valor] = String(formulario.get("situacao") ?? "").split(":");
    if (chave === "recorte" || chave === "status") q.set(chave, valor.join(":"));
    if (filtros.ausentes) q.set("ausentes", "1");
    definir(filtrosDe(`${caminho}?${q}`));
  }

  function limpar() {
    definir({ ausentes: filtros.ausentes });
    requestAnimationFrame(() => document.getElementById("entregas-filtrar")?.focus());
  }

  return (
    <form
      className={ocorrencias ? "entregas-filtros filtros-ocorrencias" : "entregas-filtros"}
      aria-label={ocorrencias ? "Filtrar entregas com ocorrência" : "Filtrar entregas"}
      onSubmit={aplicar}
    >
      <label className="campo entregas-filtro-busca">
        <span>Buscar</span>
        <input
          type="search"
          name="busca"
          placeholder="Código, nota, pedido ou nome"
          defaultValue={filtros.busca}
          maxLength={200}
        />
      </label>
      {!ocorrencias && (
        <label className="campo">
          <span>Status</span>
          <SelecaoDoFiltro icone="lista" name="situacao" value={situacao} onChange={(evento) => setSituacao(evento.target.value)}>
            <option value="" data-icone="lista">Todos{dados ? ` (${formatarInteiro(dados.total)})` : ""}</option>
            <optgroup label="Recortes do painel">
              <option value="recorte:em_transito" data-icone="transito">Em trânsito</option>
              <option value="recorte:atrasadas" data-icone="alerta">Atrasadas</option>
              <option value="recorte:entregues_hoje" data-icone="ok">Entregues hoje</option>
            </optgroup>
            <optgroup label="Status das entregas">
              {ordenarStatus(dados?.itens ?? []).map((s) => (
                <option key={s.status} value={`status:${s.status}`} data-icone={ICONES_STATUS.get(s.status) ?? "caixa"}>
                  {rotuloStatus(s.status)} ({formatarInteiro(s.total)})
                </option>
              ))}
              {filtros.status && !dados?.itens.some((s) => s.status === filtros.status) && (
                <option value={`status:${filtros.status}`} data-icone={ICONES_STATUS.get(filtros.status) ?? "caixa"}>
                  {rotuloStatus(filtros.status)}{dados ? " (0)" : ""}
                </option>
              )}
            </optgroup>
          </SelecaoDoFiltro>
        </label>
      )}
      <label className="campo">
        <span>UF destino</span>
        <SelecaoDoFiltro icone="local" name="uf" defaultValue={filtros.uf}>
          <option value="">Todas</option>
          {UFS.map((uf) => <option key={uf} value={uf}>{uf}</option>)}
        </SelecaoDoFiltro>
      </label>
      <FiltroDataHora inicial={filtros.desde} />
      <label className="campo">
        <span>Ordenar por</span>
        <SelecaoDoFiltro icone="ordem-desc" name="ordenar" defaultValue={filtros.ordenar}>
          {ORDENACOES.map((o) => <option key={o.valor} value={o.valor} data-icone={o.icone}>{o.rotulo}</option>)}
        </SelecaoDoFiltro>
      </label>
      <div className="entregas-filtros-acoes">
        <button id="entregas-filtrar" type="submit" className="entregas-filtrar">Filtrar</button>
        {temFiltros && (
          <button type="button" className="entregas-limpar-filtros" aria-label="Limpar filtros" title="Limpar filtros" onClick={limpar}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="m4 4 8 8M12 4l-8 8" />
            </svg>
          </button>
        )}
      </div>
    </form>
  );
}
