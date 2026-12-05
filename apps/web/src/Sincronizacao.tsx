/** Página "Sincronização": o retrato do coletor, atualizado sozinho. */
import type { RotaSaudeApi, SincronizacaoApi } from "@rotacerta/contratos/api";
import { ErroDaApi } from "./api.ts";
import { Aviso, Carregando } from "./componentes.tsx";
import { descreverErro } from "./logica.ts";
import { useAgora, useSincronizacao } from "./consultas.ts";
import { formatarDataHora, formatarDataHoraSegundos, formatarInteiro, haQuanto, ordenarStatus, rotuloStatus } from "./formato.ts";
import { hrefDoDetalhe, navegar } from "./navegacao.ts";

const MODOS: Record<string, { rotulo: string; classe: string; explicacao: string }> = {
  iniciando: { rotulo: "Iniciando", classe: "neutro", explicacao: "O coletor está subindo." },
  carga: { rotulo: "Carga inicial", classe: "info", explicacao: "Baixando todas as entregas pela primeira vez." },
  operando: { rotulo: "Operando", classe: "ok", explicacao: "Mantendo as entregas em dia com o portal." },
  espera: { rotulo: "Em espera", classe: "alerta", explicacao: "Aguardando uma condição do portal; retoma sozinho." },
  parado: { rotulo: "Parado", classe: "erro", explicacao: "O coletor parou e precisa de atenção." },
};

const ESTADOS_ROTA: Record<string, { rotulo: string; classe: string }> = {
  ok: { rotulo: "ok", classe: "ok" },
  lenta: { rotulo: "lenta", classe: "alerta" },
  limitada: { rotulo: "limitada (429)", classe: "alerta" },
  falhando: { rotulo: "falhando", classe: "erro" },
  desconhecido: { rotulo: "sem dados", classe: "neutro" },
};

const ROTULO_ROTA: Record<string, string> = {
  login: "Login",
  renovar: "Renovar sessão",
  conta: "Conta",
  lista: "Lista de entregas",
  detalhe: "Detalhe da entrega",
  painel: "Painel (contagens)",
};

const ROTULO_PRIORIDADE: Record<number, string> = {
  0: "0 · pedido pela interface",
  1: "1 · mudança vista pelo incremental",
  2: "2 · carga inicial (não finalizada)",
  3: "3 · carga inicial (finalizada)",
  4: "4 · divergência da reconciliação",
};

export function Sincronizacao() {
  const consulta = useSincronizacao();
  const agora = useAgora();
  const d = consulta.data;

  if (consulta.isPending) return <Carregando />;
  const descricaoErro = consulta.error
    ? descreverErro(consulta.error instanceof ErroDaApi ? consulta.error.status : undefined, consulta.error.message)
    : "";
  if (!d) return <Aviso tipo="erro">Não foi possível carregar a sincronização. {descricaoErro}</Aviso>;

  const modo = d.coletor.modo ? (MODOS[d.coletor.modo] ?? { rotulo: d.coletor.modo, classe: "neutro", explicacao: "Modo novo do coletor." }) : null;

  return (
    <section>
      <h2>Sincronização</h2>
      {consulta.isError && <Aviso tipo="alerta">{descricaoErro} Mostrando os últimos dados recebidos; tentando de novo…</Aviso>}
      <div className="grade-sinc">
        <div className="cartao">
          <h3>Coletor</h3>
          {modo ? (
            <>
              <p>
                <span className={`pilula pilula-${modo.classe}`}>{modo.rotulo}</span> <span className="discreto">{modo.explicacao}</span>
              </p>
              {d.coletor.motivo_modo && <p className="discreto">{d.coletor.motivo_modo}</p>}
            </>
          ) : (
            <p className="discreto">O coletor ainda não gravou o seu estado.</p>
          )}
          <dl>
            <Linha rotulo="Último ciclo" valor={`${haQuanto(d.incremental.ultimo_ciclo_em, agora)} (${formatarDataHoraSegundos(d.incremental.ultimo_ciclo_em)})`} />
            <Linha rotulo="Marca do incremental" valor={formatarDataHoraSegundos(d.incremental.marca)} />
            <Linha rotulo="Portal" valor={d.coletor.portal_url ?? "—"} />
            {d.conta && (
              <>
                <Linha rotulo="Empresa" valor={d.conta.nome_empresa ?? "—"} />
                <Linha rotulo="Conta" valor={`${d.conta.liberado === false ? "ambiente em preparação" : "liberada"}${d.conta.encerrado ? " · acesso encerrado" : ""}`} />
                <Linha rotulo="Acesso até" valor={formatarDataHora(d.conta.fim_em)} />
              </>
            )}
          </dl>
        </div>

        <div className="cartao">
          <h3>Carga inicial</h3>
          <Progresso d={d} />
          <dl>
            <Linha rotulo="Iniciada" valor={formatarDataHora(d.carga.iniciada_em)} />
            <Linha rotulo="Passada complementar" valor={d.carga.complementar ? "sim" : "não"} />
            <Linha rotulo="Última reconciliação" valor={d.reconciliacao.ultima_em ? `${haQuanto(d.reconciliacao.ultima_em, agora)} (${formatarDataHora(d.reconciliacao.ultima_em)})` : "nunca"} />
            <Linha rotulo="Varredura em andamento" valor={d.reconciliacao.varredura_iniciada_em ? `desde ${formatarDataHora(d.reconciliacao.varredura_iniciada_em)}, posição ${formatarInteiro(d.reconciliacao.varredura_offset)}${d.reconciliacao.varredura_teve_erro ? " (com erro)" : ""}` : "nenhuma"} />
          </dl>
        </div>

        <div className="cartao">
          <h3>Entregas</h3>
          <dl>
            <Linha rotulo="No banco" valor={formatarInteiro(d.entregas.total)} />
            <Linha rotulo="Históricos pendentes" valor={formatarInteiro(d.historicos_pendentes)} />
            <Linha rotulo="Ausentes no portal" valor={formatarInteiro(d.entregas.ausentes)} />
            <Linha rotulo="Formato inesperado" valor={formatarInteiro(d.entregas.formato_inesperado)} />
          </dl>
          {d.entregas.ausentes_itens.length > 0 && (
            <details>
              <summary>Quais estão ausentes{d.entregas.ausentes > d.entregas.ausentes_itens.length ? ` (primeiras ${d.entregas.ausentes_itens.length})` : ""}</summary>
              <ul className="alertas">
                {d.entregas.ausentes_itens.map((a) => (
                  <li key={a.codigo_rastreio}>
                    <LinkEntrega codigo={a.codigo_rastreio} /> <span className="discreto">· desde {formatarDataHora(a.ausente_desde)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {d.entregas.formato_inesperado_itens.length > 0 && (
            <details>
              <summary>Quais têm formato inesperado{d.entregas.formato_inesperado > d.entregas.formato_inesperado_itens.length ? ` (primeiras ${d.entregas.formato_inesperado_itens.length})` : ""}</summary>
              <ul className="alertas">
                {d.entregas.formato_inesperado_itens.map((f) => (
                  <li key={f.codigo_rastreio}>
                    <LinkEntrega codigo={f.codigo_rastreio} /> <span className="discreto">· {f.campos_invalidos.join(", ") || "campo não identificado"}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>

      <div className="cartao largo">
        <h3>Saúde por rota do portal</h3>
        <div className="tabela-envoltorio">
          <table className="tabela tabela-simples">
            <thead>
              <tr>
                <th>Rota</th>
                <th>Estado</th>
                <th>Latência</th>
                <th>Falhas seguidas</th>
                <th>Último sucesso</th>
                <th>Última falha</th>
                <th>Último erro</th>
              </tr>
            </thead>
            <tbody>
              {d.rotas.map((r) => (
                <LinhaRota key={r.rota} r={r} agora={agora} />
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grade-sinc">
        <div className="cartao">
          <h3>Fila de detalhes</h3>
          <p>
            <strong>{formatarInteiro(d.fila.pendentes)}</strong> pendentes · <strong>{formatarInteiro(d.fila.esgotadas)}</strong> esgotadas
          </p>
          {d.fila.esgotadas_itens.length > 0 && (
            <details>
              <summary>Esgotadas ({formatarInteiro(d.fila.esgotadas)})</summary>
              <ul className="alertas">
                {d.fila.esgotadas_itens.map((e) => (
                  <li key={e.codigo_rastreio}>
                    <LinkEntrega codigo={e.codigo_rastreio} /> <span className="discreto">· {e.tentativas} tentativas{e.ultimo_erro ? ` · ${e.ultimo_erro}` : ""}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {d.fila.por_prioridade.length === 0 ? (
            <p className="discreto">Fila vazia.</p>
          ) : (
            <table className="tabela tabela-simples">
              <thead>
                <tr>
                  <th>Prioridade</th>
                  <th className="num">Pendentes</th>
                  <th className="num">Esgotadas</th>
                </tr>
              </thead>
              <tbody>
                {d.fila.por_prioridade.map((p) => (
                  <tr key={p.prioridade}>
                    <td>{ROTULO_PRIORIDADE[p.prioridade] ?? p.prioridade}</td>
                    <td className="num">{formatarInteiro(p.pendentes)}</td>
                    <td className="num">{formatarInteiro(p.esgotadas)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="cartao">
          <h3>Contagem por status: aqui × painel do portal</h3>
          <table className="tabela tabela-simples">
            <thead>
              <tr>
                <th>Status</th>
                <th className="num">Local</th>
                <th className="num">Painel</th>
              </tr>
            </thead>
            <tbody>
              {ordenarStatus(d.contagem.itens).map((i) => (
                <tr key={i.status} className={i.painel !== null && i.painel !== i.local ? "linha-diverge" : undefined}>
                  <td>{rotuloStatus(i.status)}</td>
                  <td className="num">{formatarInteiro(i.local)}</td>
                  <td className="num">{i.painel === null ? "—" : formatarInteiro(i.painel)}</td>
                </tr>
              ))}
              {d.contagem.sem_status > 0 && (
                <tr className="linha-diverge">
                  <td>sem status (formato inesperado)</td>
                  <td className="num">{formatarInteiro(d.contagem.sem_status)}</td>
                  <td className="num">—</td>
                </tr>
              )}
              <tr className="linha-total">
                <td>Total</td>
                <td className="num">{formatarInteiro(d.contagem.total_local)}</td>
                <td className="num">{d.contagem.total_painel === null ? "—" : formatarInteiro(d.contagem.total_painel)}</td>
              </tr>
            </tbody>
          </table>
          {d.contagem.divergente_ciclos > 0 && (
            <p className="discreto">Divergente há {d.contagem.divergente_ciclos} ciclo(s) seguido(s); o alerta abre a partir de 2.</p>
          )}
        </div>
      </div>

      <div className="cartao largo">
        <h3>Alertas abertos ({formatarInteiro(d.alertas.abertos)})</h3>
        {d.alertas.itens.length === 0 ? (
          <p className="discreto">Nenhum alerta aberto.</p>
        ) : (
          <ul className="alertas">
            {d.alertas.itens.map((a) => (
              <li key={a.id}>
                <strong>{a.tipo}</strong>
                {a.contagem > 1 && <span className="marca marca-neutra">{a.contagem}×</span>}
                {a.codigo_rastreio && (
                  <>
                    {" "}
                    <LinkEntrega codigo={a.codigo_rastreio} />
                  </>
                )}
                <span className="discreto"> · {haQuanto(a.ultimo_em, agora)}</span>
                {Object.keys(a.detalhes).length > 0 && <code className="detalhes">{JSON.stringify(a.detalhes)}</code>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {Object.keys(d.contadores).length > 0 && (
        <div className="cartao largo">
          <h3>Contadores do coletor</h3>
          <dl className="contadores">
            {Object.entries(d.contadores).map(([k, v]) => (
              <Linha key={k} rotulo={k.replaceAll("_", " ")} valor={formatarInteiro(v)} />
            ))}
          </dl>
        </div>
      )}
    </section>
  );
}

function LinkEntrega({ codigo }: { codigo: string }) {
  return (
    <a
      href={hrefDoDetalhe(codigo)}
      onClick={(ev) => {
        ev.preventDefault();
        navegar(hrefDoDetalhe(codigo));
      }}
    >
      {codigo}
    </a>
  );
}

function Linha({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div className="dado">
      <dt>{rotulo}</dt>
      <dd>{valor}</dd>
    </div>
  );
}

function Progresso({ d }: { d: SincronizacaoApi }) {
  const { carga } = d;
  const pct = carga.percentual;
  return (
    <div>
      <div className="progresso" role="progressbar" aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}>
        <div className={`progresso-barra${carga.concluida ? " completo" : ""}`} style={{ width: `${pct ?? 0}%` }} />
      </div>
      <p>
        {carga.concluida ? "Concluída" : "Em andamento"} · {formatarInteiro(carga.offset)} de {carga.total_inicial === null ? "?" : formatarInteiro(carga.total_inicial)}
        {pct !== null ? ` (${String(pct).replace(".", ",")}%)` : ""}
      </p>
    </div>
  );
}

function LinhaRota({ r, agora }: { r: RotaSaudeApi; agora: number }) {
  const estado = ESTADOS_ROTA[r.estado] ?? { rotulo: r.estado, classe: "neutro" };
  return (
    <tr>
      <td>{ROTULO_ROTA[r.rota] ?? r.rota}</td>
      <td>
        <span className={`pilula pilula-${estado.classe}`}>{estado.rotulo}</span>
      </td>
      <td>{r.latencia_ms === null ? "—" : `${formatarInteiro(r.latencia_ms)} ms`}</td>
      <td>{r.falhas_consecutivas}</td>
      <td>{r.ultimo_sucesso_em ? haQuanto(r.ultimo_sucesso_em, agora) : "—"}</td>
      <td>{r.ultima_falha_em ? haQuanto(r.ultima_falha_em, agora) : "—"}</td>
      <td className="discreto">{r.ultimo_erro ?? "—"}</td>
    </tr>
  );
}
