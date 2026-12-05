/** Página "Sincronização": o retrato do coletor, atualizado sozinho. */
import type { RotaSaudeApi, SincronizacaoApi } from "@rotacerta/contratos/api";
import { ErroDaApi } from "./api.ts";
import { Aviso, Carregando, LinkRastreio } from "./componentes.tsx";
import { descreverErro } from "./logica.ts";
import { useAgora, useSincronizacao } from "./consultas.ts";
import { formatarDataHora, formatarDataHoraSegundos, formatarInteiro, haQuanto, ordenarStatus, rotuloStatus } from "./formato.ts";
import { AjudaDaSincronizacao, SeloDeSincronizacao, type EstadoDaSincronizacao } from "./apresentacao/AjudaDaSincronizacao.tsx";
import { AlertasDaSincronizacao } from "./apresentacao/AlertasDaSincronizacao.tsx";
import { HistoricosDaSincronizacao } from "./apresentacao/HistoricosDaSincronizacao.tsx";
import { OrigemDoDado } from "./apresentacao/OrigemDoDado.tsx";
import "./apresentacao/sincronizacao.css";

const MODOS: Record<string, EstadoDaSincronizacao> = {
  iniciando: { rotulo: "Iniciando", tom: "neutro", explicacao: "O coletor está preparando a sincronização." },
  carga: { rotulo: "Carga inicial", tom: "info", explicacao: "O coletor está buscando as entregas pela primeira vez." },
  operando: { rotulo: "Operando", tom: "ok", explicacao: "O coletor está acompanhando as mudanças nas entregas." },
  espera: { rotulo: "Em espera", tom: "alerta", explicacao: "O coletor aguarda uma condição do portal para retomar as consultas." },
  parado: { rotulo: "Parado", tom: "erro", explicacao: "O coletor interrompeu a sincronização e precisa de atenção." },
};

const ESTADOS_ROTA: Record<string, EstadoDaSincronizacao> = {
  ok: { rotulo: "Respondendo", tom: "ok", explicacao: "A última consulta à rota recebeu uma resposta dentro do tempo esperado." },
  lenta: { rotulo: "Lenta", tom: "alerta", explicacao: "A última consulta respondeu, mas levou mais tempo que o limite de latência do coletor." },
  limitada: { rotulo: "Limitada (429)", tom: "alerta", explicacao: "O portal limitou a frequência de consultas. O coletor aguarda antes de voltar a consultar." },
  falhando: { rotulo: "Falhando", tom: "erro", explicacao: "A rota está retornando erro ou a conexão falhou. Veja a última falha e o último erro registrados." },
  desconhecido: { rotulo: "Sem dados", tom: "neutro", explicacao: "Ainda não há uma resposta observada para avaliar a rota." },
};

const ESTADOS_CONTA = {
  encerrada: { rotulo: "Acesso encerrado", tom: "erro", explicacao: "O portal informou que o acesso às entregas encerrou." },
  preparando: { rotulo: "Em preparação", tom: "alerta", explicacao: "O portal ainda está preparando o ambiente da conta." },
  liberada: { rotulo: "Liberada", tom: "ok", explicacao: "O portal informou que a conta está liberada para consulta." },
  desconhecida: { rotulo: "Sem confirmação", tom: "neutro", explicacao: "Ainda não há confirmação de que o ambiente da conta está liberado." },
} satisfies Record<string, EstadoDaSincronizacao>;

const SEM_ESTADO: EstadoDaSincronizacao = {
  rotulo: "Aguardando dados", tom: "neutro", explicacao: "O coletor ainda não gravou o seu estado.",
};

const ROTULO_ROTA: Record<string, string> = {
  login: "Login",
  renovar: "Renovar sessão",
  conta: "Conta",
  lista: "Lista de entregas",
  detalhe: "Detalhe da entrega",
  painel: "Painel (contagens)",
};

export function Sincronizacao() {
  const consulta = useSincronizacao();
  const agora = useAgora();
  const d = consulta.data;

  const descricaoErro = consulta.error
    ? descreverErro(consulta.error instanceof ErroDaApi ? consulta.error.status : undefined, consulta.error.message)
    : "";
  if (!d) return (
    <section className="sincronizacao">
      <h1>Sincronização</h1>
      {consulta.isPending ? <Carregando /> : <Aviso tipo="erro">Não foi possível carregar a sincronização. {descricaoErro}</Aviso>}
    </section>
  );

  const modo = d.coletor.modo ? estadoConhecido(MODOS, d.coletor.modo) : SEM_ESTADO;
  const conta = d.conta;
  let estadoConta: EstadoDaSincronizacao = ESTADOS_CONTA.desconhecida;
  if (conta?.encerrado) estadoConta = ESTADOS_CONTA.encerrada;
  else if (conta?.liberado === false) estadoConta = ESTADOS_CONTA.preparando;
  else if (conta?.liberado === true) estadoConta = ESTADOS_CONTA.liberada;

  return (
    <section className="sincronizacao">
      <h1>Sincronização</h1>
      {consulta.isError && <Aviso tipo="alerta">{descricaoErro} Mostrando os últimos dados recebidos; tentando de novo…</Aviso>}
      <div className="grade-sinc">
        <div className="cartao">
          <div className="sinc-cabecalho-cartao">
            <h2>Coletor</h2>
            <SeloDeSincronizacao estado={modo} />
          </div>
          {d.coletor.motivo_modo && <p className="sinc-motivo">{d.coletor.motivo_modo}</p>}
          <dl>
            <Linha rotulo="Último ciclo incremental" valor={<Momento instante={d.incremental.ultimo_ciclo_em} agora={agora} />} />
            <Linha
              rotulo={<AjudaDaSincronizacao rotulo="Marca do incremental" explicacao="Data de referência usada pelo coletor para buscar as entregas que mudaram desde as consultas anteriores." />}
              valor={formatarDataHoraSegundos(d.incremental.marca)}
            />
            <Linha rotulo={<OrigemDoDado origem="portal" />} valor={d.coletor.portal_url ?? "—"} />
            {conta && (
              <>
                <Linha rotulo="Empresa" valor={conta.nome_empresa ?? "—"} />
                <Linha rotulo="Conta" valor={<SeloDeSincronizacao estado={estadoConta} />} />
                <Linha rotulo="Acesso até" valor={formatarDataHora(conta.fim_em)} />
              </>
            )}
          </dl>
        </div>

        <div className="cartao">
          <h2><AjudaDaSincronizacao rotulo="Carga inicial" explicacao="Leitura inicial das entregas no portal. O histórico de cada entrega é consultado pela fila de detalhes." /></h2>
          <Progresso d={d} />
          <dl>
            <Linha rotulo="Iniciada" valor={formatarDataHora(d.carga.iniciada_em)} />
            <Linha rotulo="Passada complementar" valor={d.carga.complementar ? "Sim" : "Não"} />
            <Linha
              rotulo={<AjudaDaSincronizacao rotulo="Última reconciliação" explicacao="Última conferência registrada entre as entregas da base e as informações do portal." />}
              valor={<Momento instante={d.reconciliacao.ultima_em} agora={agora} />}
            />
            <Linha rotulo="Varredura em andamento" valor={d.reconciliacao.varredura_iniciada_em ? `desde ${formatarDataHora(d.reconciliacao.varredura_iniciada_em)}, posição ${formatarInteiro(d.reconciliacao.varredura_offset)}${d.reconciliacao.varredura_teve_erro ? " (com erro)" : ""}` : "nenhuma"} />
          </dl>
        </div>

        <div className="cartao">
          <h2>Entregas na base</h2>
          <dl>
            <Linha rotulo={<OrigemDoDado origem="base" rotulo="No banco" />} valor={formatarInteiro(d.entregas.total)} />
            <Linha rotulo={<AjudaDaSincronizacao rotulo="Ausentes no portal" explicacao="Entregas já guardadas na base cuja ausência no portal foi confirmada." />} valor={formatarInteiro(d.entregas.ausentes)} />
            <Linha rotulo="Formato inesperado" valor={formatarInteiro(d.entregas.formato_inesperado)} />
          </dl>
          {d.entregas.ausentes_itens.length > 0 && (
            <details className="sinc-expansivel">
              <summary>Quais estão ausentes{d.entregas.ausentes > d.entregas.ausentes_itens.length ? ` (primeiras ${d.entregas.ausentes_itens.length})` : ""}</summary>
              <ul className="alertas">
                {d.entregas.ausentes_itens.map((a) => (
                  <li key={a.codigo_rastreio}>
                    <LinkRastreio codigo={a.codigo_rastreio} /> <span className="discreto">· desde {formatarDataHora(a.ausente_desde)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {d.entregas.formato_inesperado_itens.length > 0 && (
            <details className="sinc-expansivel">
              <summary>Quais têm formato inesperado{d.entregas.formato_inesperado > d.entregas.formato_inesperado_itens.length ? ` (primeiras ${d.entregas.formato_inesperado_itens.length})` : ""}</summary>
              <ul className="alertas">
                {d.entregas.formato_inesperado_itens.map((f) => (
                  <li key={f.codigo_rastreio}>
                    <LinkRastreio codigo={f.codigo_rastreio} /> <span className="discreto">· {f.campos_invalidos.join(", ") || "campo não identificado"}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>

      <HistoricosDaSincronizacao pendentes={d.historicos_pendentes} fila={d.fila} />

      <section className="cartao" aria-labelledby="sinc-titulo-rotas">
        <h2 id="sinc-titulo-rotas">Saúde por rota do portal</h2>
        {d.rotas.length === 0 ? <p className="sinc-estado-vazio">Ainda não há respostas do portal registradas.</p> : (
          <div className="tabela-envoltorio">
            <table className="tabela tabela-simples sinc-tabela-rotas">
              <thead>
                <tr>
                  <th scope="col">Rota</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Latência</th>
                  <th scope="col">Falhas seguidas</th>
                  <th scope="col">Último sucesso</th>
                  <th scope="col">Última falha</th>
                  <th scope="col">Último erro</th>
                </tr>
              </thead>
              <tbody>
                {d.rotas.map((r) => <LinhaRota key={r.rota} r={r} agora={agora} />)}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="cartao" aria-labelledby="sinc-titulo-contagem">
        <h2 id="sinc-titulo-contagem">Conferência de contagens por status</h2>
        <div className="tabela-envoltorio">
          <table className="tabela tabela-simples">
            <thead>
              <tr>
                <th>Status</th>
                <th className="num"><OrigemDoDado origem="base" rotulo="Base local" /></th>
                <th className="num"><OrigemDoDado origem="portal" rotulo="Painel do portal" /></th>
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
        </div>
        {d.contagem.divergente_ciclos > 0 && (
          <p className="discreto">Ciclos consecutivos com divergência: {formatarInteiro(d.contagem.divergente_ciclos)}.</p>
        )}
      </section>

      {Object.keys(d.contadores).length > 0 && (
        <div className="cartao">
          <h2>Contadores do coletor</h2>
          <dl className="contadores">
            {Object.entries(d.contadores).map(([k, v]) => (
              <Linha key={k} rotulo={k.replaceAll("_", " ")} valor={formatarInteiro(v)} />
            ))}
          </dl>
        </div>
      )}
      <AlertasDaSincronizacao alertas={d.alertas} agora={agora} />
    </section>
  );
}

function estadoConhecido(estados: Record<string, EstadoDaSincronizacao>, estado: string): EstadoDaSincronizacao {
  return Object.hasOwn(estados, estado) ? estados[estado] : {
    rotulo: estado, tom: "neutro", explicacao: "Estado informado pelo coletor.",
  };
}

function Linha({ rotulo, valor }: { rotulo: React.ReactNode; valor: React.ReactNode }) {
  return (
    <div className="dado">
      <dt>{rotulo}</dt>
      <dd>{valor}</dd>
    </div>
  );
}

function Momento({ instante, agora }: { instante: string | null; agora: number }) {
  return instante ? <time dateTime={instante} title={formatarDataHoraSegundos(instante)}>{haQuanto(instante, agora, "longo")}</time> : "—";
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
  const estado = estadoConhecido(ESTADOS_ROTA, r.estado);
  return (
    <tr>
      <td>{ROTULO_ROTA[r.rota] ?? r.rota}</td>
      <td>
        <SeloDeSincronizacao estado={estado} />
      </td>
      <td>{r.latencia_ms === null ? "—" : `${formatarInteiro(r.latencia_ms)} ms`}</td>
      <td>{r.falhas_consecutivas}</td>
      <td><Momento instante={r.ultimo_sucesso_em} agora={agora} /></td>
      <td><Momento instante={r.ultima_falha_em} agora={agora} /></td>
      <td className="discreto">{r.ultimo_erro ?? "—"}</td>
    </tr>
  );
}
