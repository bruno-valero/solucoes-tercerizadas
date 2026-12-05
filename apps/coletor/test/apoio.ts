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
import type { Config } from "../src/config.ts";
import { OPCOES_CONEXAO_LOCK, type FabricaConexaoLock } from "../src/guardas.ts";
import { ClientePortal } from "../src/http.ts";
import { Limitador } from "../src/limitador.ts";
import { criarLogMemoria, type Log } from "../src/log.ts";
import { Portal } from "../src/portal.ts";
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
  const portal = await criarPortalFalso({
    totalGeradas: 30,
    diretorioBundle: null,
    limiteRequisicoes: { max: 1000, janelaMs: 2000 },
    limiteLogin: { max: 1000, janelaMs: 300_000 },
    ...opcoesPortal,
  });
  const banco = await criarBancoMigrado();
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
      await portal.fechar();
      await banco.apagar();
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
