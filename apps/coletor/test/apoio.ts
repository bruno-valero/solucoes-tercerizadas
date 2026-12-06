/**
 * Apoio aos testes do coletor: portal falso in-process + banco migrado próprio por teste.
 * Nunca o portal real.
 */
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after } from "node:test";
import { criarBancoMigrado, encerrarBancos, PULAR, type BancoTeste } from "../../../packages/banco/test/apoio.ts";
import { criarPortalFalso, type OpcoesPortalFalso, type PortalFalso } from "../../portal-falso/src/index.ts";
import { executarColetor, type OpcoesColetor } from "../src/coletor.ts";
import { criarConexao } from "@rotacerta/banco";
import { hashEntregaLista } from "@rotacerta/contratos";
import type { Config } from "../src/config.ts";
import { OPCOES_CONEXAO_LOCK, type FabricaConexaoLock } from "../src/guardas.ts";
import { RITMO_PADRAO } from "../src/politica-incremental.ts";
import { ClientePortal } from "../src/http.ts";
import { Limitador } from "../src/limitador.ts";
import { criarLogMemoria, type Log } from "../src/log.ts";
import { Portal } from "../src/portal.ts";
import { ordenarHistorico } from "../src/repositorio.ts";
import { Sessao, type OpcoesSessao } from "../src/sessao.ts";
import { Telemetria } from "../src/telemetria.ts";

export { PULAR };

// No nível do módulo (raiz dos testes): um `after` registrado dentro de um `it` valeria só para ele.
after(() => encerrarBancos());

export interface Ambiente {
  portal: PortalFalso;
  banco: BancoTeste;
  log: Log & { linhas: string[] };
  /** Pilha de peças montadas sobre o mesmo banco ("um processo"). Chamar de novo = reinício. */
  montar(opcoes?: { sessao?: Partial<OpcoesSessao>; http?: Record<string, number>; baseUrl?: string }): Pecas;
  /** Quantas requisições o portal recebeu por rota (login, renovar, conta, lista...). */
  requisicoes(rota?: string): number;
  fechar(): Promise<void>;
}

export interface Pecas {
  telemetria: Telemetria;
  limitador: Limitador;
  cliente: ClientePortal;
  sessao: Sessao;
  portal: Portal;
}

/** Portal pequeno e rápido, com limites folgados (cada teste aperta o que precisa). */
export async function criarAmbiente(opcoesPortal: OpcoesPortalFalso = {}): Promise<Ambiente> {
  const banco = await criarBancoMigrado();
  const portal = await criarPortalFalso({
    totalGeradas: 30,
    diretorioBundle: null,
    limiteRequisicoes: { max: 1000, janelaMs: 2000 },
    limiteLogin: { max: 1000, janelaMs: 300_000 },
    ...opcoesPortal,
  }).catch(async (erro: unknown) => {
    await banco.apagar();
    throw erro;
  });
  const log = criarLogMemoria();
  return {
    portal,
    banco,
    log,
    montar(o = {}) {
      const telemetria = new Telemetria(banco.sql, log, { descargaMs: 50 });
      // Ritmo inicial no teto (10 req/s): os testes não podem ficar lentos antes do primeiro cabeçalho.
      const limitador = new Limitador(log, { ritmoInicial: 10 });
      const cliente = new ClientePortal(
        { baseUrl: o.baseUrl ?? portal.url, timeoutMs: 3_000, backoffBaseMs: 50, backoffTetoMs: 200, ...o.http },
        log,
        telemetria,
        limitador,
      );
      const sessao = new Sessao(banco.sql, cliente, log, telemetria, { login: "demo", senha: "demo123", ...o.sessao });
      return { telemetria, limitador, cliente, sessao, portal: new Portal(cliente, sessao, log, telemetria) };
    },
    requisicoes(rota) {
      const r = portal.controle.estado().requisicoes;
      return rota ? (r[rota] ?? 0) : Object.values(r).reduce((s, n) => s + n, 0);
    },
    async fechar() {
      try {
        await portal.fechar();
      } finally {
        await banco.apagar();
      }
    },
  };
}

/** Conexão dedicada do lock, no banco do teste (como o `principal.ts` faz com DATABASE_URL). */
export const fabricaLock = (amb: Ambiente): FabricaConexaoLock => () => criarConexao(amb.banco.url, OPCOES_CONEXAO_LOCK);

export function configDe(portal: PortalFalso, extra: Partial<Config> = {}): Config {
  return {
    portalUrl: portal.url,
    login: "demo",
    senha: "demo123",
    credenciaisPreenchidas: true,
    timeoutMs: 3_000,
    timeoutAuthMs: 3_000,
    loginsPorHora: 100,
    modo: "demo",
    margemIncrementalMs: 300_000,
    ritmoIncremental: RITMO_PADRAO,
    prefixoDados: "/v2",
    clientePortal: "portal-web/3.4.1",
    reconciliacaoIntervaloMs: 900_000,
    ...extra,
  };
}

/** Roda o coletor em segundo plano com intervalos curtos; `parar()` encerra e espera. */
export function rodarColetor(amb: Ambiente, o: Partial<OpcoesColetor> = {}) {
  const controle = new AbortController();
  const promessa = executarColetor({
    sql: amb.banco.sql,
    conexaoLock: fabricaLock(amb),
    config: configDe(amb.portal),
    log: amb.log,
    sinal: controle.signal,
    intervalos: { cicloMs: 100, contaMs: 200, esperaMs: 200, lockMs: 100, erroBaseMs: 50, erroTetoMs: 200 },
    http: { timeoutMs: 3_000, backoffBaseMs: 50, backoffTetoMs: 200 },
    limitador: { ritmoInicial: 10 },
    telemetria: { descargaMs: 50 },
    ...o,
  });
  // Observa a rejeição imediatamente e a devolve ao teste em parar().
  void promessa.catch(() => {});
  return {
    promessa,
    async parar() {
      controle.abort();
      await promessa;
    },
  };
}

/** Espera `condicao` ficar verdadeira (consulta a cada 50 ms). */
export async function esperarAte(condicao: () => Promise<boolean> | boolean, timeoutMs = 10_000, descricao = "condição"): Promise<void> {
  const fim = Date.now() + timeoutMs;
  while (Date.now() < fim) {
    if (await condicao()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`tempo esgotado esperando: ${descricao}`);
}

export async function modoAtual(amb: Ambiente): Promise<{ modo: string; motivo_modo: string | null }> {
  const [l] = await amb.banco.sql<{ modo: string; motivo_modo: string | null }[]>`select modo, motivo_modo from estado_coletor where id = 1`;
  return l!;
}

export const esperarModo = (amb: Ambiente, modo: string, timeoutMs = 10_000) =>
  esperarAte(async () => (await modoAtual(amb)).modo === modo, timeoutMs, `modo ${modo}`);

export interface PedidoRecebido {
  metodo: string;
  caminho: string;
  cabecalhos: IncomingHttpHeaders;
}

/**
 * Servidor mínimo que responde o que o teste mandar, para casos que o portal falso não produz
 * (renovação 400/404, login 401 sem código) e para conferir os cabeçalhos que chegam.
 * `responder` devolve status, corpo (objeto → JSON; texto → como veio) e cabeçalhos.
 */
export async function servidorStub(
  responder: (p: PedidoRecebido) => { status: number; corpo?: unknown; cabecalhos?: Record<string, string> },
): Promise<{ url: string; pedidos: PedidoRecebido[]; fechar(): Promise<void> }> {
  const pedidos: PedidoRecebido[] = [];
  const servidor = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on("end", () => {
      const p = { metodo: req.method ?? "", caminho: req.url ?? "", cabecalhos: req.headers };
      pedidos.push(p);
      const r = responder(p);
      const texto = typeof r.corpo === "string" ? r.corpo : r.corpo === undefined ? "" : JSON.stringify(r.corpo);
      const tipo = typeof r.corpo === "string" ? "text/html" : "application/json";
      res.writeHead(r.status, { "Content-Type": tipo, ...r.cabecalhos });
      res.end(texto);
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", () => ok()));
  const porta = (servidor.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${porta}`,
    pedidos,
    fechar: () =>
      new Promise<void>((ok) => {
        servidor.close(() => ok());
        servidor.closeAllConnections();
      }),
  };
}

/** Uma resposta de login bem-sucedida, como a do portal (para o stub). */
export function loginOk(cookie = "cookie-stub-1"): { status: number; corpo: unknown; cabecalhos: Record<string, string> } {
  return {
    status: 200,
    corpo: { access_token: "eyJh.stub.token", expira_em: new Date(Date.now() + 180_000).toISOString(), liberado: true },
    cabecalhos: { "Set-Cookie": `rc_rt=${cookie}; HttpOnly; Path=/api/_/auth; Max-Age=28800` },
  };
}

/** Opções de um coletor rápido para os testes de sincronização (ritmo alto, incremental curto). */
export const RAPIDO: Partial<OpcoesColetor> = {
  limitador: { ritmoInicial: 300, ritmoMaximo: 300 },
  // Reconciliação desligada por padrão (os testes dela ligam): a releitura das não finais mudaria
  // as contagens de detalhes dos outros testes.
  sincronizador: { incrementalMs: [150, 250], progressoMs: 1_000, ociosoMaxMs: 100, fila: { backoffBaseMs: 200, backoffTetoMs: 1_000 }, reconciliacaoMs: null },
};

const chaveOc = (o: unknown) => {
  const x = (o ?? {}) as Record<string, unknown>;
  return JSON.stringify([x.tipo ?? null, x.descricao ?? null, x.local ?? null, x.ocorrido_em ?? null]);
};

function normalizarDatas(objeto: Record<string, unknown>): Record<string, unknown> {
  const normalizado = { ...objeto };
  for (const campo of ["criado_em", "atualizado_em", "entregue_em", "ocorrido_em"]) {
    const valor = objeto[campo];
    if (typeof valor === "string" && Number.isFinite(Date.parse(valor))) normalizado[campo] = new Date(valor).toISOString();
  }
  return normalizado;
}

/**
 * Critério I11 (base = portal): para cada entrega do portal, uma linha no banco com o hash dos campos
 * do contrato igual ao do portal e o histórico igual (em ordem cronológica, sem lacunas nem duplicatas), sem
 * histórico pendente e sem a marca de ausente. Uma linha que só existe no banco precisa estar marcada
 * `ausente_no_portal` (etapa 9). Devolve as divergências (vazio = convergiu). `ignorar`: códigos fora do critério.
 */
export async function divergencias(amb: Ambiente, ignorar: Set<string> = new Set()): Promise<string[]> {
  const portal = amb.portal.controle.entregas();
  const linhas = await amb.banco.sql<
    { codigo_rastreio: string; hash_lista: string; historico_pendente: boolean; ausente_no_portal: boolean; tipado: Record<string, unknown> }[]
  >`
    select codigo_rastreio, hash_lista, historico_pendente, ausente_no_portal,
      to_jsonb(e) || jsonb_build_object(
        'destinatario', jsonb_build_object('nome', destinatario_nome, 'cidade', destinatario_cidade, 'uf', destinatario_uf),
        'origem', jsonb_build_object('cidade', origem_cidade, 'uf', origem_uf)
      ) as tipado from entregas e`;
  const porCodigo = new Map(linhas.map((l) => [l.codigo_rastreio, l]));
  const ocs = await amb.banco.sql<{ codigo_rastreio: string; tipo: string; descricao: string; local: string; ocorrido_em: Date }[]>`
    select codigo_rastreio, tipo, descricao, local, ocorrido_em from ocorrencias order by codigo_rastreio, seq`;
  const historicos = new Map<string, string[]>();
  for (const o of ocs) {
    const h = historicos.get(o.codigo_rastreio) ?? [];
    h.push(chaveOc({ ...o, ocorrido_em: o.ocorrido_em?.toISOString() }));
    historicos.set(o.codigo_rastreio, h);
  }
  const problemas: string[] = [];
  const codigosDoPortal = new Set(portal.map((p) => p.codigo_rastreio));
  for (const { codigo_rastreio: codigo, ausente_no_portal } of linhas) {
    if (!codigosDoPortal.has(codigo) && !ignorar.has(codigo) && !ausente_no_portal) problemas.push(`${codigo}: existe só no banco`);
  }
  for (const p of portal) {
    const codigo = p.codigo_rastreio as string;
    if (ignorar.has(codigo)) continue;
    const l = porCodigo.get(codigo);
    if (!l) {
      problemas.push(`${codigo}: falta no banco`);
      continue;
    }
    if (l.hash_lista !== hashEntregaLista(p)) problemas.push(`${codigo}: campos do contrato diferentes`);
    if (hashEntregaLista(normalizarDatas(l.tipado)) !== hashEntregaLista(normalizarDatas(p))) {
      problemas.push(`${codigo}: colunas tipadas diferentes`);
    }
    // O coletor guarda em ordem cronológica (decisão do candidato), qualquer que seja a ordem do portal.
    const esperado = ordenarHistorico(p.ocorrencias as Record<string, unknown>[]).historico.map((o) => chaveOc(normalizarDatas(o)));
    const guardado = historicos.get(codigo) ?? [];
    if (JSON.stringify(esperado) !== JSON.stringify(guardado)) {
      problemas.push(`${codigo}: histórico diferente (portal ${esperado.length}, banco ${guardado.length})`);
    }
    if (l.historico_pendente) problemas.push(`${codigo}: histórico pendente`);
    if (l.ausente_no_portal) problemas.push(`${codigo}: marcada ausente, mas está no portal`);
  }
  return problemas;
}

/** Espera a carga terminar, a fila esvaziar e o I11 valer. Mostra as divergências se não convergir. */
export async function esperarConvergencia(amb: Ambiente, timeoutMs = 60_000, ignorar?: Set<string>): Promise<void> {
  let ultimas: string[] = [];
  try {
    await esperarAte(
      async () => {
        const [e] = await amb.banco.sql<{ fase_a_concluida: boolean }[]>`select fase_a_concluida from estado_coletor`;
        const [f] = await amb.banco.sql<{ n: number }[]>`select count(*) as n from fila_detalhes`;
        if (!e!.fase_a_concluida || f!.n > 0) return false;
        ultimas = await divergencias(amb, ignorar);
        return ultimas.length === 0;
      },
      timeoutMs,
      "convergência (I11)",
    );
  } catch (e) {
    throw new Error(`${(e as Error).message}: ${ultimas.slice(0, 8).join(" | ") || "carga ou fila não terminaram"}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Reconciliação (etapa 9)
// ---------------------------------------------------------------------------------------------

/** Coletor rápido com a reconciliação ligada: a primeira varredura começa logo depois da carga. */
export function comReconciliacao(base: Partial<OpcoesColetor> = RAPIDO, extra: Record<string, unknown> = {}): Partial<OpcoesColetor> {
  return { ...base, sincronizador: { ...base.sincronizador, reconciliacaoMs: 600_000, ...extra } };
}

/** Varredura devagar o bastante para injetar falhas no meio dela: 10 por página, 30 req/s. */
export const VARREDURA_LENTA: Partial<OpcoesColetor> = comReconciliacao({
  ...RAPIDO,
  limitador: { ritmoInicial: 30, ritmoMaximo: 30 },
  sincronizador: { ...RAPIDO.sincronizador, porPagina: 10 },
});

export interface ResumoVarredura {
  varredura: number;
  completa: boolean;
  entregas: number;
  divergencias: number;
  candidatas: number;
  ausentes_marcadas: number;
  nao_finais_releitura: number;
  painel_confere: boolean | null;
  duracao_s: number;
}

export async function estadoVarredura(amb: Ambiente) {
  const [l] = await amb.banco.sql<
    { varredura_id: number; varredura_etapa: string | null; varredura_offset: number | null; ultima_reconciliacao_resumo: ResumoVarredura | null }[]
  >`select varredura_id, varredura_etapa, varredura_offset, ultima_reconciliacao_resumo from estado_coletor where id = 1`;
  return l!;
}

/** Espera concluir uma varredura de id maior que `depoisDe`; devolve o resumo dela. */
export async function esperarVarredura(amb: Ambiente, depoisDe = 0, timeoutMs = 90_000): Promise<ResumoVarredura> {
  let resumo: ResumoVarredura | null = null;
  await esperarAte(async () => {
    resumo = (await estadoVarredura(amb)).ultima_reconciliacao_resumo;
    return resumo !== null && resumo.varredura > depoisDe;
  }, timeoutMs, `varredura de reconciliação depois da ${depoisDe}`);
  return resumo as unknown as ResumoVarredura;
}

/** Como o botão "reconciliar agora" (a API grava o pedido). */
export async function pedirVarredura(amb: Ambiente): Promise<void> {
  await amb.banco.sql`update atividade_interface set reconciliar_pedido_em = now() where id = 1`;
}

export async function ausentes(amb: Ambiente): Promise<string[]> {
  return (await amb.banco.sql<{ codigo_rastreio: string }[]>`
    select codigo_rastreio from entregas where ausente_no_portal order by codigo_rastreio`).map((l) => l.codigo_rastreio);
}

export async function alertaAberto(amb: Ambiente, chave: string): Promise<boolean> {
  const [l] = await amb.banco.sql`select 1 from alertas where chave = ${chave} and resolvido_em is null`;
  return l !== undefined;
}

export const FINAIS = ["entregue", "devolvida", "cancelada"];

export const esperarFilaVazia = (amb: Ambiente, timeoutMs = 15_000) =>
  esperarAte(async () => (await amb.banco.sql`select 1 from fila_detalhes where estado = 'pendente'`).length === 0, timeoutMs, "fila vazia");
