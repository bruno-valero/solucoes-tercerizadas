/**
 * Servidor HTTP do portal falso: reproduz a API `/api/_/...` do portal RotaCerta (comportamento
 * validado no portal real, ver `amostras-api/validacao/README.md`), serve o front-end original e
 * expõe o controle da simulação em `/_controle/...`.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { CLIENTE_PORTAL, ORDENACOES, PedidoSessao, PREFIXO_API } from "@rotacerta/contratos";
import { criarControle, tratarControleHttp, type Controle } from "./controle.ts";
import type { Contexto } from "./contexto.ts";
import { formatarDataHora, interpretarDataHora, interpretarDataHoraEstrita } from "./datas.ts";
import { Falhas, type ChaveRota } from "./falhas.ts";
import { servirEstatico } from "./estatico.ts";
import { carregarAmostras } from "./gerador.ts";
import { Limitador } from "./limitador.ts";
import { serializarDetalhe, serializarResumo, type CampoExtra, type Registro } from "./modelo.ts";
import { resolverOpcoes, type OpcoesPortalFalso } from "./opcoes.ts";
import { Relogio } from "./relogio.ts";
import { Sessoes, type Credenciais } from "./sessoes.ts";
import { Simulacao, type Ordenacao } from "./simulacao.ts";

export interface PortalFalso {
  /** Base para o coletor (`PORTAL_URL`): ele anexa `/api/_/...`. Sem barra final. */
  url: string;
  porta: number;
  controle: Controle;
  fechar(): Promise<void>;
}

interface Resposta {
  status: number;
  corpo: unknown;
  cabecalhos?: Record<string, string | string[]>;
}

interface Rota {
  chave: ChaveRota;
  metodos: string[];
  autenticada: boolean;
  v2: boolean;
  parametro?: string;
}

const NOME_COOKIE = "rc_rt";
const LIMITE_CORPO = 2_000_000;

const MENSAGENS_AUTH: Record<string, string> = {
  token_expirado: "Token expirado.",
  token_invalido: "Token inválido.",
  // Igual ao real (`amostras-api/validacao/sonda-1-renovar-cookie-antigo.json`).
  sessao_invalida: "Sessão inválida. Faça login novamente.",
};

/** Erros 403 do estado da conta (`efeitoConta`). HIPÓTESE: os códigos e as mensagens são inventados. */
const ERROS_CONTA = {
  acesso_expirado: "O período de acesso às entregas terminou.",
  ambiente_em_preparacao: "O ambiente está em preparação. Tente novamente mais tarde.",
} as const;

/** Qual restrição a conta impõe agora: encerrada tem precedência sobre não liberada. */
function restricaoDaConta(ctx: Contexto): keyof typeof ERROS_CONTA | null {
  if (ctx.conta.encerrado) return "acesso_expirado";
  if (!ctx.conta.liberado) return "ambiente_em_preparacao";
  return null;
}

/** Um `%` malformado na URL não pode virar erro 500: o valor cru é usado e não casa com nenhuma entrega. */
function decodificar(texto: string): string {
  try {
    return decodeURIComponent(texto);
  } catch {
    return texto;
  }
}

function resolverRota(sub: string): Rota | null {
  const partes = sub.split("/").filter(Boolean);
  const [a, b, c] = partes;
  const n = partes.length;
  if (a === "auth" && n === 2) {
    if (b === "sessao") return { chave: "login", metodos: ["POST"], autenticada: false, v2: false };
    if (b === "renovar") return { chave: "renovar", metodos: ["POST"], autenticada: false, v2: false };
    if (b === "sair") return { chave: "sair", metodos: ["POST"], autenticada: false, v2: false };
  }
  if (a === "conta" && n === 2 && (b === "estado" || b === "perfil")) {
    return { chave: "conta", metodos: b === "estado" ? ["GET"] : ["GET", "POST"], autenticada: true, v2: false };
  }
  if (a === "v2" && b === "painel" && c === "resumo" && n === 3) {
    return { chave: "painel", metodos: ["GET"], autenticada: true, v2: true };
  }
  if (a === "v2" && b === "entregas" && n === 2) return { chave: "lista", metodos: ["GET"], autenticada: true, v2: true };
  if (a === "v2" && b === "entregas" && n === 3) {
    return { chave: "detalhe", metodos: ["GET"], autenticada: true, v2: true, parametro: decodificar(c as string) };
  }
  if (a === "envio" && n === 2) {
    return { chave: "envio", metodos: ["GET", "POST"], autenticada: false, v2: false, parametro: b as string };
  }
  return null;
}

/** O link de envio é segredo: o caminho `/envio/<link>` nunca vai para o log. */
function redigirUrl(url: string | undefined): string {
  return (url ?? "").replace(/(\/envio\/)[^/?#]*/g, "$1<REDIGIDO>");
}

const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function lerCorpo(req: IncomingMessage): Promise<string> {
  return new Promise((resolver, rejeitar) => {
    const blocos: Buffer[] = [];
    let total = 0;
    req.on("data", (b: Buffer) => {
      total += b.length;
      if (total <= LIMITE_CORPO) blocos.push(b);
    });
    req.on("end", () => resolver(Buffer.concat(blocos).toString("utf8")));
    req.on("error", rejeitar);
  });
}

function jsonDe(texto: string): { ok: true; valor: unknown } | { ok: false } {
  if (texto.trim() === "") return { ok: true, valor: undefined };
  try {
    return { ok: true, valor: JSON.parse(texto) };
  } catch {
    return { ok: false };
  }
}

function enviar(res: ServerResponse, r: Resposta, truncar?: { fracao: number; modo: "corpo" | "conexao" }): void {
  const texto = JSON.stringify(r.corpo);
  const completo = Buffer.from(texto, "utf8");
  const cabecalhos = { "Content-Type": "application/json", "Cache-Control": "no-store", ...r.cabecalhos };
  if (!truncar) {
    res.writeHead(r.status, { ...cabecalhos, "Content-Length": completo.length });
    res.end(completo);
    return;
  }
  const parte = completo.subarray(0, Math.max(1, Math.floor(completo.length * truncar.fracao)));
  if (truncar.modo === "conexao") {
    // Anuncia o tamanho completo, entrega só um pedaço e derruba a conexão.
    res.writeHead(r.status, { ...cabecalhos, "Content-Length": completo.length });
    res.write(parte, () => res.destroy());
    return;
  }
  res.writeHead(r.status, { ...cabecalhos, "Content-Length": parte.length });
  res.end(parte);
}

const erro = (status: number, codigo: string, mensagem: string, cabecalhos?: Resposta["cabecalhos"]): Resposta => ({
  status,
  corpo: { erro: codigo, mensagem },
  ...(cabecalhos ? { cabecalhos } : {}),
});

/**
 * 404 de rota inexistente. OBSERVADO (sonda de versões, `/v1` e `/v3` de entregas): corpo
 * `{"detail": "Not Found"}`, sem `X-RateLimit-*` e sem o envelope `{"erro", "mensagem"}` da aplicação.
 * O 404 do DETALHE de um código inexistente é outro: `nao_encontrado` com mensagem.
 */
const rotaNaoEncontrada = (): Resposta => ({ status: 404, corpo: { detail: "Not Found" } });

/** Valores padrão da falha `descontinuacao`. HIPÓTESE: o real nunca mandou `Deprecation` nem `Sunset`. */
const DEPRECATION_PADRAO = "true";
const SUNSET_PADRAO = "Thu, 31 Dec 2026 23:59:59 GMT";

const PAGINA_MANUTENCAO =
  '<!DOCTYPE html>\n<html lang="pt-BR"><head><meta charset="utf-8"><title>503 Serviço indisponível</title></head>' +
  "<body><h1>Portal em manutenção</h1><p>Voltamos em instantes.</p></body></html>\n";

function enviarManutencao(res: ServerResponse): void {
  const corpo = Buffer.from(PAGINA_MANUTENCAO, "utf8");
  res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", "Content-Length": corpo.length, "Cache-Control": "no-store" });
  res.end(corpo);
}

function cookieDe(req: IncomingMessage): string | undefined {
  for (const par of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = par.trim().split("=");
    if (k === NOME_COOKIE) return v.join("=");
  }
  return undefined;
}

function definirCookie(valor: string, maxAgeSegundos: number): string {
  return `${NOME_COOKIE}=${valor}; HttpOnly; Path=${PREFIXO_API}/auth; Max-Age=${maxAgeSegundos}`;
}

function inteiroPositivo(texto: string | null): number | undefined {
  if (texto === null || !/^\d+$/.test(texto.trim())) return undefined;
  const n = Number(texto);
  return n >= 1 ? n : undefined;
}

function campoExtraDe(ctx: Contexto, rota: ChaveRota): CampoExtra {
  const f = ctx.falhas.consultar("campo_novo", rota);
  if (!f) return null;
  const ciclo = ["normal", "alta", "urgente"];
  return {
    nome: f.nome ?? "prioridade",
    valor: (r: Registro) =>
      f.valor !== undefined
        ? f.valor
        : ciclo[[...r.codigo_rastreio].reduce((s, ch) => s + ch.charCodeAt(0), 0) % ciclo.length],
  };
}

/**
 * `Retry-After` do 429, só com a opção `retryAfter`. HIPÓTESE: nunca recebemos um 429 do portal real
 * (os cabeçalhos `X-RateLimit-*` sim, nas respostas 200); o formato do 429 e o `Retry-After` são suposição.
 * Em segundos, no mínimo 1.
 */
function retryAfterDe(ctx: Contexto, segundos: number): Record<string, string> {
  return ctx.retryAfter ? { "Retry-After": String(Math.max(1, Math.ceil(segundos))) } : {};
}

function resposta(ctx: Contexto, corpoToken: Credenciais): Resposta {
  return {
    status: 200,
    corpo: {
      access_token: corpoToken.token,
      // Na linha do tempo do cabeçalho `Date` (a dos dados), não na do relógio do protocolo.
      expira_em: formatarDataHora(ctx.sim.agoraMs + corpoToken.ttlMs),
      liberado: ctx.conta.liberado,
    },
    cabecalhos: { "Set-Cookie": definirCookie(corpoToken.cookie, corpoToken.cookieMaxAgeSegundos) },
  };
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------

function login(ctx: Contexto, req: IncomingMessage, corpo: unknown): Resposta {
  const tentativa = ctx.limiteLogin.registrar(req.socket.remoteAddress ?? "?");
  if (!tentativa.permitido) {
    return erro(
      429,
      "limite_excedido",
      "Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente.",
      retryAfterDe(ctx, tentativa.resetSegundos),
    );
  }
  const pedido = PedidoSessao.safeParse(corpo);
  if (!pedido.success) return erro(400, "requisicao_invalida", "Informe login e senha.");
  const { login: usuario, senha } = pedido.data;
  const cred = ctx.opcoes.credenciais;
  if (usuario !== cred.login || senha !== cred.senha) {
    return erro(401, "credenciais_invalidas", "Login ou senha incorretos.");
  }
  if (!ctx.conta.ativada) return erro(403, "conta_nao_ativada", "Sua conta ainda não foi ativada.");
  if (ctx.conta.encerrado) return erro(403, "acesso_expirado", "O período de acesso às entregas terminou.");
  return resposta(ctx, ctx.sessoes.criar(usuario));
}

function renovar(ctx: Contexto, req: IncomingMessage): Resposta {
  const cookie = cookieDe(req);
  if (ctx.efeitoConta.renovar && ctx.sessoes.cookieValido(cookie)) {
    const restricao = restricaoDaConta(ctx);
    if (restricao) return erro(403, restricao, ERROS_CONTA[restricao]);
  }
  const r = ctx.sessoes.renovar(cookie);
  if ("erro" in r) return erro(401, "sessao_invalida", MENSAGENS_AUTH.sessao_invalida as string);
  return resposta(ctx, r);
}

function sair(ctx: Contexto, req: IncomingMessage): Resposta {
  ctx.sessoes.sair(cookieDe(req));
  return {
    status: 200,
    corpo: { ok: true },
    cabecalhos: { "Set-Cookie": `${NOME_COOKIE}=; HttpOnly; Path=${PREFIXO_API}/auth; Max-Age=0` },
  };
}

function estadoConta(ctx: Contexto): Resposta {
  const c = ctx.conta;
  return {
    status: 200,
    corpo: {
      nome_empresa: c.nomeEmpresa,
      login: ctx.opcoes.credenciais.login,
      liberado: c.liberado,
      fim_em: c.fimEm,
      envio_link: c.envioLink,
      encerrado: c.encerrado,
      prazo_envio_em: c.prazoEnvioEm,
      perfil: c.perfil,
    },
  };
}

function perfil(ctx: Contexto, req: IncomingMessage): Resposta {
  if (req.method === "POST") return erro(409, "ja_respondido", "O questionário já foi respondido.");
  return { status: 200, corpo: { nome: ctx.conta.nomeResponsavel, respondido: true, questoes: [] } };
}

function envio(ctx: Contexto, req: IncomingMessage, link: string): Resposta {
  if (link !== ctx.conta.envioLink) return erro(404, "nao_encontrado", "Link de envio não encontrado.");
  if (req.method === "POST") {
    return { status: 200, corpo: { recebido_em: formatarDataHora(ctx.sim.agoraMs) } };
  }
  return {
    status: 200,
    corpo: { nome: ctx.conta.nomeResponsavel, prazo_envio_em: ctx.conta.prazoEnvioEm, ultimo_envio_em: null },
  };
}

function lista(ctx: Contexto, url: URL, vazio: boolean): Resposta {
  const q = url.searchParams;
  const pagina = inteiroPositivo(q.get("pagina")) ?? 1;
  // O portal real recorta em silêncio: o valor valendo é o devolvido na resposta.
  const porPagina = Math.min(inteiroPositivo(q.get("por_pagina")) ?? 20, 50);
  const ordenar = q.get("ordenar") || "-criado_em";
  if (!(ORDENACOES as readonly string[]).includes(ordenar)) {
    return erro(400, "parametro_invalido", `Valor inválido para ordenar: ${ordenar}.`);
  }
  let desdeMs: number | undefined;
  const desde = q.get("atualizado_desde");
  if (desde) {
    const ms = ctx.opcoes.atualizadoDesdeEstrito ? interpretarDataHoraEstrita(desde) : interpretarDataHora(desde);
    if (ms === null) return erro(400, "parametro_invalido", "Valor inválido para atualizado_desde.");
    desdeMs = ms;
  }
  const filtrados = vazio
    ? []
    : ctx.sim.consultar({
        ordenar: ordenar as Ordenacao,
        ...(q.get("busca") ? { busca: q.get("busca") as string } : {}),
        ...(q.get("status") ? { status: q.get("status") as string } : {}),
        ...(q.get("uf_destino") ? { uf: q.get("uf_destino") as string } : {}),
        ...(desdeMs !== undefined ? { desdeMs } : {}),
      });
  const extra = campoExtraDe(ctx, "lista");
  const inicio = (pagina - 1) * porPagina;
  const corpo = {
    itens: filtrados.slice(inicio, inicio + porPagina).map((r) => serializarResumo(r, extra)),
    pagina,
    por_pagina: porPagina,
    total: filtrados.length,
    total_paginas: Math.ceil(filtrados.length / porPagina),
  };
  // Falha `envelope_sem_itens`: 200 sem `itens` e sem `total` (o envelope mudou).
  if (ctx.falhas.consultar("envelope_sem_itens", "lista")) {
    const { itens: _itens, total: _total, ...semItens } = corpo;
    return { status: 200, corpo: semItens };
  }
  return { status: 200, corpo };
}

function detalhe(ctx: Contexto, codigo: string, vazio: boolean): Resposta {
  const r = vazio ? undefined : ctx.sim.obter(codigo);
  if (!r) return erro(404, "nao_encontrado", "Entrega não encontrada.");
  return { status: 200, corpo: serializarDetalhe(r, campoExtraDe(ctx, "detalhe")) };
}

// ---------------------------------------------------------------------------
// Fluxo de uma requisição à API
// ---------------------------------------------------------------------------

async function tratarApi(ctx: Contexto, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const textoCorpo = await lerCorpo(req);
  const rota = resolverRota(url.pathname.slice(PREFIXO_API.length));
  const chave = rota?.chave ?? null;
  ctx.contadores[chave ?? "desconhecida"] = (ctx.contadores[chave ?? "desconhecida"] ?? 0) + 1;

  // Manutenção vem "de fora" da aplicação (nginx): antes de qualquer verificação.
  if (ctx.falhas.consultar("manutencao_503", chave)) return enviarManutencao(res);

  if (req.headers["x-rc-client"] !== CLIENTE_PORTAL || ctx.falhas.consultar("cliente_nao_suportado", chave)) {
    return enviar(res, erro(400, "cliente_nao_suportado", "Cliente não suportado."));
  }
  // Rota inexistente (ou removida, com a falha `rota_inexistente`): o 404 do framework, antes de
  // limite, autenticação e de qualquer outra verificação.
  if (!rota || ctx.falhas.consultar("rota_inexistente", rota.chave)) return enviar(res, rotaNaoEncontrada());

  // Falha `descontinuacao`: a rota segue funcionando, mas as respostas anunciam o fim. Vale para
  // toda resposta daqui em diante (inclusive erros).
  const aviso = ctx.falhas.consultar("descontinuacao", rota.chave);
  const avisos: Record<string, string> = aviso
    ? { Deprecation: aviso.deprecation ?? DEPRECATION_PADRAO, Sunset: aviso.sunset ?? SUNSET_PADRAO }
    : {};
  const saida = (r: Resposta, truncar?: { fracao: number; modo: "corpo" | "conexao" }) =>
    enviar(res, aviso ? { ...r, cabecalhos: { ...avisos, ...r.cabecalhos } } : r, truncar);

  if (!rota.metodos.includes(req.method ?? "")) {
    return saida(erro(405, "metodo_nao_permitido", "Método não permitido."));
  }

  const lento = ctx.falhas.consultar("latencia", rota.chave);
  if (lento) await dormir(lento.ms ?? 1000);

  const cabecalhos: Record<string, string | string[]> = {};
  let resetV2: number | undefined;
  if (rota.v2) {
    const l = ctx.limiteApi.registrar(req.socket.remoteAddress ?? "?");
    cabecalhos["X-RateLimit-Limit"] = String(l.limite);
    cabecalhos["X-RateLimit-Remaining"] = String(l.restante);
    cabecalhos["X-RateLimit-Reset"] = String(l.resetSegundos);
    resetV2 = l.resetSegundos;
    if (!l.permitido) {
      // HIPÓTESE: o corpo do 429 (código e mensagem) vem do texto do front-end (`bundle/`), não de uma resposta real.
      Object.assign(cabecalhos, retryAfterDe(ctx, l.resetSegundos));
      return saida(erro(429, "limite_requisicoes", "Muitas consultas em sequência. Aguarde alguns segundos.", cabecalhos));
    }
  }
  if (ctx.falhas.consultar("erro_429", rota.chave)) {
    const login = rota.chave === "login";
    Object.assign(
      cabecalhos,
      retryAfterDe(ctx, resetV2 ?? (login ? ctx.limiteLogin.config.janelaMs : ctx.limiteApi.janelaAtualMs()) / 1000),
    );
    return saida(
      login
        ? erro(429, "limite_excedido", "Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente.", cabecalhos)
        : erro(429, "limite_requisicoes", "Muitas consultas em sequência. Aguarde alguns segundos.", cabecalhos),
    );
  }
  if (ctx.falhas.consultar("erro_500", rota.chave, url.pathname)) {
    return saida(erro(500, "erro_interno", "Erro interno do servidor.", cabecalhos));
  }
  // 503 em JSON, da aplicação (OBSERVADO: `servico_indisponivel` em /v2/entregas e no detalhe, intermitente,
  // sumia na retentativa). HIPÓTESE: o texto da mensagem e os cabeçalhos de limite (copiados do 500 observado).
  if (ctx.falhas.consultar("servico_indisponivel_503", rota.chave)) {
    return saida(erro(503, "servico_indisponivel", "Serviço temporariamente indisponível.", cabecalhos));
  }

  if (rota.autenticada) {
    const autorizacao = req.headers.authorization ?? "";
    const token = autorizacao.startsWith("Bearer ") ? autorizacao.slice(7).trim() : undefined;
    const v = ctx.sessoes.verificar(token);
    if (!v.ok) return saida(erro(401, v.erro, MENSAGENS_AUTH[v.erro] as string, cabecalhos));
  }

  // Estado da conta sobre /v2 (opcional; o real nunca foi visto nesses estados).
  let vazio = false;
  if (rota.v2 && ctx.efeitoConta.v2 !== "normal") {
    const restricao = restricaoDaConta(ctx);
    if (restricao && ctx.efeitoConta.v2 === "403") {
      return saida(erro(403, restricao, ERROS_CONTA[restricao], cabecalhos));
    }
    vazio = restricao !== null;
  }

  const json = jsonDe(textoCorpo);
  if (!json.ok && req.method === "POST") {
    return saida(erro(400, "requisicao_invalida", "Corpo da requisição inválido.", cabecalhos));
  }
  const corpo = json.ok ? json.valor : undefined;

  let r: Resposta;
  switch (rota.chave) {
    case "login":
      r = login(ctx, req, corpo);
      break;
    case "renovar":
      r = renovar(ctx, req);
      break;
    case "sair":
      r = sair(ctx, req);
      break;
    case "conta":
      r = url.pathname.endsWith("/perfil") ? perfil(ctx, req) : estadoConta(ctx);
      break;
    case "painel": {
      const corpo = ctx.sim.painel(vazio);
      // Falha `painel_divergente`: a contagem de um status no painel deixa de bater com a lista.
      const div = ctx.falhas.consultar("painel_divergente", "painel");
      if (div) {
        const porStatus = corpo.por_status as Record<string, number>;
        const st = div.status ?? "entregue";
        porStatus[st] = Math.max(0, (porStatus[st] ?? 0) + (div.delta ?? 1));
      }
      r = { status: 200, corpo };
      break;
    }
    case "lista":
      r = lista(ctx, url, vazio);
      break;
    case "detalhe":
      r = detalhe(ctx, rota.parametro as string, vazio);
      break;
    case "envio":
      r = envio(ctx, req, rota.parametro as string);
      break;
  }
  r.cabecalhos = { ...cabecalhos, ...r.cabecalhos };

  let truncar: { fracao: number; modo: "corpo" | "conexao" } | undefined;
  if (r.status < 300) {
    const f = ctx.falhas.consultar("json_truncado", rota.chave);
    if (f) truncar = { fracao: f.fracao ?? 0.5, modo: f.modo ?? "corpo" };
  }
  saida(r, truncar);
}

async function tratarControle(controle: Controle, req: IncomingMessage, res: ServerResponse, url: URL) {
  const json = jsonDe(await lerCorpo(req));
  if (!json.ok || (json.valor !== undefined && (typeof json.valor !== "object" || json.valor === null))) {
    return enviar(res, erro(400, "controle", "O corpo precisa ser um objeto JSON."));
  }
  const r = tratarControleHttp(controle, req.method ?? "GET", url.pathname.slice("/_controle".length), (json.valor ?? {}) as Record<string, unknown>);
  enviar(res, { status: r.status, corpo: r.corpo });
}

// ---------------------------------------------------------------------------
// Criação
// ---------------------------------------------------------------------------

/**
 * Sobe o portal falso. Por padrão usa um relógio manual (determinístico) e uma porta livre;
 * veja `OpcoesPortalFalso`.
 */
export async function criarPortalFalso(opcoes: OpcoesPortalFalso = {}): Promise<PortalFalso> {
  const cfg = resolverOpcoes(opcoes);
  const relogio = new Relogio(cfg.relogio);
  const amostras = cfg.diretorioAmostras ? carregarAmostras(cfg.diretorioAmostras) : [];
  let ultimaAmostra = 0;
  for (const a of amostras) {
    for (const campo of [a.criado_em, a.atualizado_em]) ultimaAmostra = Math.max(ultimaAmostra, interpretarDataHora(campo) ?? 0);
  }
  // O tempo dos dados não pode começar antes das amostras reais (elas não podem estar no futuro).
  relogio.garantirInicioApos(ultimaAmostra + 60_000);
  const sim = new Simulacao(
    {
      semente: cfg.semente,
      totalGeradas: cfg.totalGeradas,
      dias: cfg.dias,
      amostras,
      entregasPorHora: cfg.entregasPorHora,
      intervaloOcorrenciaMs: cfg.intervaloOcorrenciaMs,
      empates: cfg.empates,
      mutacaoAtualizadoEm: cfg.mutacaoAtualizadoEm,
      atrasoVisibilidadeMs: cfg.atrasoVisibilidadeMs,
    },
    relogio.agoraSim(),
  );
  const ctx: Contexto = {
    opcoes: cfg,
    relogio,
    sim,
    falhas: new Falhas(() => relogio.agora(), cfg.semente + 104729),
    sessoes: new Sessoes(
      { ttlTokenMs: cfg.tokenTtlMs, ttlCookieMs: cfg.cookieTtlMs, expiracaoCookie: cfg.expiracaoCookie },
      () => relogio.agora(),
      () => relogio.agoraSim(),
    ),
    limiteApi: new Limitador(cfg.limiteRequisicoes, () => relogio.agora(), cfg.semente + 7919),
    limiteLogin: new Limitador(cfg.limiteLogin, () => relogio.agora()),
    conta: { ...cfg.conta },
    efeitoConta: { ...cfg.efeitoConta },
    retryAfter: cfg.retryAfter,
    contadores: {},
    sincronizar: () => sim.avancarAte(relogio.agoraSim()),
  };
  if (cfg.janelaVariavel) ctx.limiteApi.definirJanelaVariavel(cfg.janelaVariavel);
  const controle = criarControle(ctx);

  const servidor = createServer((req, res) => {
    const inicio = Date.now();
    res.on("close", () => cfg.log?.(`${req.method} ${redigirUrl(req.url)} -> ${res.statusCode} (${Date.now() - inicio} ms)`));
    // O tempo dos dados avança até agora e o `Date` de TODA resposta (API, controle e front-end) vem
    // dele, não do relógio do Node: assim o cabeçalho é coerente com `criado_em`/`atualizado_em`.
    ctx.sincronizar();
    res.setHeader("Date", new Date(sim.agoraMs).toUTCString());
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      enviar(res, erro(400, "requisicao_invalida", "Endereço inválido."));
      return;
    }
    const caminho = url.pathname;
    let tarefa: Promise<void>;
    if (caminho === "/_controle" || caminho.startsWith("/_controle/")) {
      tarefa = tratarControle(controle, req, res, url);
    } else if (caminho === PREFIXO_API || caminho.startsWith(`${PREFIXO_API}/`)) {
      tarefa = tratarApi(ctx, req, res, url);
    } else if (caminho === "/api" || caminho.startsWith("/api/")) {
      enviar(res, rotaNaoEncontrada());
      return;
    } else {
      tarefa = servirEstatico(req, res, cfg.diretorioBundle, caminho);
    }
    tarefa.catch((e: unknown) => {
      cfg.log?.(`ERRO ${req.method} ${redigirUrl(req.url)}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      if (!res.headersSent) enviar(res, erro(500, "erro_interno", "Erro interno do servidor."));
      else res.destroy();
    });
  });

  await new Promise<void>((ok, falha) => {
    servidor.once("error", falha);
    servidor.listen(cfg.porta, cfg.host, () => ok());
  });
  const porta = (servidor.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${porta}`,
    porta,
    controle,
    fechar: () =>
      new Promise<void>((ok) => {
        servidor.close(() => ok());
        servidor.closeAllConnections();
      }),
  };
}
