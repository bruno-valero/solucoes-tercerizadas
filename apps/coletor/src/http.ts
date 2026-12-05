/**
 * Cliente HTTP de baixo nível do portal: `PORTAL_URL` + `/api/_` + caminho.
 *
 * Toda tentativa passa pelo `Limitador`. Política de retentativa:
 * - 429: espera `Retry-After`; sem ele, `X-RateLimit-Reset`; sem nenhum, backoff exponencial com
 *   jitter. A espera vale para todas as requisições (pausa global). Rotas com `repetir429: false`
 *   (o login) recebem o 429 de volta, porque lá ele significa `limite_excedido`.
 * - 5xx, rede, timeout, 2xx com JSON inválido (truncado): retentativa com backoff, até
 *   `tentativas`; depois, `ErroPortal`. O 503 em HTML (manutenção) é tratado sem exigir JSON.
 * - Os demais status (2xx, 4xx) voltam para quem chamou, que decide o que significam.
 *
 * Cookie `rc_rt`: o portal o troca a cada renovação e invalida o anterior. Por isso o cookie
 * novo é entregue a `aoReceberCookie` assim que os CABEÇALHOS chegam, antes de ler o corpo:
 * se o corpo vier truncado, o cookie novo já está gravado, e a próxima tentativa usa ele
 * (`cookie` é lido de novo a cada tentativa).
 *
 * Identificação: `X-RC-Client: portal-web/3.4.1` (obrigatório; sem ele o portal responde 400)
 * e `User-Agent: rotacerta-sync/0.1` (identificação honesta; sem dados pessoais).
 */
import { CLIENTE_PORTAL, PREFIXO_API } from "@rotacerta/contratos";
import { codigoErro, ErroPortal, type TipoFalha } from "./erros.ts";
import type { Limitador } from "./limitador.ts";
import { segundosAteReset } from "./limitador.ts";
import type { Log } from "./log.ts";
import type { RotaSaude, Telemetria } from "./telemetria.ts";
import { backoff, dormir, duracao } from "./tempo.ts";

export const USER_AGENT = "rotacerta-sync/0.1";
const NOME_COOKIE = "rc_rt";

export interface PedidoPortal {
  rota: RotaSaude;
  metodo: "GET" | "POST";
  /** Caminho depois de `/api/_`, ex.: `/auth/sessao`, `/v2/entregas?pagina=1`. */
  caminho: string;
  corpo?: unknown;
  token?: string;
  /** Cookie `rc_rt` a enviar, lido a cada tentativa. */
  cookie?: () => string | null;
  /** Chamado com o `rc_rt` novo assim que os cabeçalhos chegam (antes do corpo). */
  aoReceberCookie?: (valor: string, maxAgeS: number | null) => Promise<void>;
  /** Tentativas para 5xx, rede, timeout e JSON inválido. Padrão: o do cliente. */
  tentativas?: number;
  /** `false`: devolve o 429 em vez de esperar e repetir. Padrão `true`. */
  repetir429?: boolean;
}

export interface RespostaPortal {
  status: number;
  /** Corpo JSON interpretado; `undefined` se vazio ou não JSON (ex.: 4xx em HTML). */
  corpo: unknown;
  cabecalhos: Headers;
  /** Cabeçalho `Date` do portal, em ms (`null` se ausente): o relógio do portal. */
  dataPortalMs: number | null;
  /** Instante local em que a resposta chegou. */
  recebidaEmMs: number;
  latenciaMs: number;
}

export interface OpcoesCliente {
  baseUrl: string;
  timeoutMs?: number;
  /** Padrão 4. */
  tentativas?: number;
  backoffBaseMs?: number;
  backoffTetoMs?: number;
  /** 429 seguidos numa mesma requisição antes de desistir (o laço tenta depois). Padrão 8. */
  max429?: number;
}

type Tentativa =
  | { tipo: "resposta"; resposta: RespostaPortal; jsonOk: boolean; html: boolean }
  | { tipo: "falha"; falha: TipoFalha; detalhe: string };

export class ClientePortal {
  readonly #base: string;
  readonly #log: Log;
  readonly #telemetria: Telemetria;
  readonly #limitador: Limitador;
  readonly #timeoutMs: number;
  readonly #tentativas: number;
  readonly #backoffBaseMs: number;
  readonly #backoffTetoMs: number;
  readonly #max429: number;

  constructor(opcoes: OpcoesCliente, log: Log, telemetria: Telemetria, limitador: Limitador) {
    this.#base = opcoes.baseUrl.replace(/\/+$/, "") + PREFIXO_API;
    this.#log = log;
    this.#telemetria = telemetria;
    this.#limitador = limitador;
    this.#timeoutMs = opcoes.timeoutMs ?? 15_000;
    this.#tentativas = opcoes.tentativas ?? 4;
    this.#backoffBaseMs = opcoes.backoffBaseMs ?? 1_000;
    this.#backoffTetoMs = opcoes.backoffTetoMs ?? 30_000;
    this.#max429 = opcoes.max429 ?? 8;
  }

  get limitador(): Limitador {
    return this.#limitador;
  }

  async requisitar(p: PedidoPortal): Promise<RespostaPortal> {
    const maxFalhas = p.tentativas ?? this.#tentativas;
    let falhas = 0;
    let seguidos429 = 0;
    for (;;) {
      const t = await this.#limitador.executar(() => this.#tentar(p));

      let falha: { tipo: TipoFalha; detalhe: string; status?: number } | undefined;
      if (t.tipo === "falha") {
        falha = { tipo: t.falha, detalhe: t.detalhe };
      } else {
        const r = t.resposta;
        if (r.status === 429 && p.repetir429 !== false) {
          seguidos429++;
          const { ms, fonte } = espera429(r.cabecalhos, seguidos429, this.#backoffBaseMs);
          this.#telemetria.incrementar("erros_429");
          await this.#telemetria.limitada(p.rota, `429 ${codigoErro(r.corpo) ?? ""}`.trim());
          if (seguidos429 > this.#max429) {
            throw new ErroPortal(p.rota, "limite", `${seguidos429} respostas 429 seguidas em ${p.rota}`, 429);
          }
          this.#log("http", `429 em ${p.rota}: aguardando ${duracao(ms)} (${fonte})`);
          this.#limitador.pausar(ms);
          continue;
        }
        if (r.status === 503 && t.html) {
          falha = { tipo: "manutencao", detalhe: "503 em HTML (manutenção)", status: 503 };
        } else if (r.status >= 500) {
          falha = { tipo: "http_5xx", detalhe: `${r.status} ${codigoErro(r.corpo) ?? (t.html ? "(HTML)" : "")}`.trim(), status: r.status };
        } else if (r.status >= 200 && r.status < 300 && !t.jsonOk) {
          falha = { tipo: "json_invalido", detalhe: `${r.status} com corpo que não é JSON válido (truncado?)`, status: r.status };
        } else {
          await this.#telemetria.sucesso(p.rota, r.latenciaMs);
          return r;
        }
      }

      falhas++;
      this.#telemetria.incrementar(`erros_${falha.tipo}`);
      await this.#telemetria.falha(p.rota, falha.detalhe);
      if (falhas >= maxFalhas) {
        throw new ErroPortal(p.rota, falha.tipo, `${p.rota}: ${falha.detalhe} (${falhas} tentativa(s))`, falha.status);
      }
      const ms = backoff(falhas, this.#backoffBaseMs, this.#backoffTetoMs);
      this.#log("http", `${falha.detalhe} em ${p.rota}: nova tentativa em ${duracao(ms)} (${falhas + 1}/${maxFalhas})`);
      await dormir(ms);
    }
  }

  async #tentar(p: PedidoPortal): Promise<Tentativa> {
    const cabecalhos: Record<string, string> = {
      Accept: "application/json",
      "X-RC-Client": CLIENTE_PORTAL,
      "User-Agent": USER_AGENT,
    };
    if (p.token) cabecalhos.Authorization = `Bearer ${p.token}`;
    const cookie = p.cookie?.();
    if (cookie) cabecalhos.Cookie = `${NOME_COOKIE}=${cookie}`;
    if (p.corpo !== undefined) cabecalhos["Content-Type"] = "application/json";

    this.#telemetria.incrementar("requisicoes");
    const inicio = Date.now();
    let res: Response;
    try {
      res = await fetch(this.#base + p.caminho, {
        method: p.metodo,
        headers: cabecalhos,
        ...(p.corpo !== undefined ? { body: JSON.stringify(p.corpo) } : {}),
        redirect: "manual",
        // Cobre também a leitura do corpo.
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (e) {
      return falhaDeRede(e, this.#timeoutMs);
    }
    this.#limitador.observar(res.headers);

    const novo = extrairCookie(res.headers.getSetCookie());
    if (novo && p.aoReceberCookie) await p.aoReceberCookie(novo.valor, novo.maxAgeS);

    let texto: string;
    try {
      texto = await res.text();
    } catch (e) {
      return falhaDeRede(e, this.#timeoutMs, "corpo interrompido");
    }
    const recebidaEmMs = Date.now();
    let corpo: unknown;
    let jsonOk = false;
    if (texto.length > 0) {
      try {
        corpo = JSON.parse(texto);
        jsonOk = true;
      } catch {
        /* tratado por quem chamou: 2xx → json_invalido; 4xx → corpo indefinido */
      }
    }
    const data = Date.parse(res.headers.get("date") ?? "");
    return {
      tipo: "resposta",
      jsonOk,
      html: /text\/html/i.test(res.headers.get("content-type") ?? ""),
      resposta: {
        status: res.status,
        corpo,
        cabecalhos: res.headers,
        dataPortalMs: Number.isFinite(data) ? data : null,
        recebidaEmMs,
        latenciaMs: recebidaEmMs - inicio,
      },
    };
  }
}

function falhaDeRede(e: unknown, timeoutMs: number, contexto = "falha de rede"): Tentativa {
  const nome = (e as Error)?.name;
  if (nome === "TimeoutError" || nome === "AbortError") {
    return { tipo: "falha", falha: "timeout", detalhe: `sem resposta em ${duracao(timeoutMs)}` };
  }
  const causa = (e as { cause?: { code?: string; message?: string } })?.cause;
  return { tipo: "falha", falha: "rede", detalhe: `${contexto} (${causa?.code ?? causa?.message ?? (e as Error)?.message ?? "?"})` };
}

/** `rc_rt` de `Set-Cookie`, com `Max-Age` (segundos). Um valor vazio (logout) é ignorado. */
export function extrairCookie(setCookie: string[]): { valor: string; maxAgeS: number | null } | null {
  for (const linha of setCookie) {
    const [par, ...atributos] = linha.split(";");
    const igual = par?.indexOf("=") ?? -1;
    if (!par || igual < 0 || par.slice(0, igual).trim() !== NOME_COOKIE) continue;
    const valor = par.slice(igual + 1).trim();
    if (!valor) continue;
    let maxAgeS: number | null = null;
    for (const a of atributos) {
      const m = a.trim().match(/^max-age=(\d+)$/i);
      if (m) maxAgeS = Number(m[1]);
    }
    return { valor, maxAgeS };
  }
  return null;
}

/**
 * Quanto esperar depois de um 429: `Retry-After` (segundos ou data HTTP), senão
 * `X-RateLimit-Reset`, senão backoff exponencial com jitter. Mais uma folga de até 250 ms.
 */
export function espera429(cabecalhos: Headers, seguidos: number, baseMs: number): { ms: number; fonte: string } {
  const folga = Math.round(Math.random() * 250);
  const ra = cabecalhos.get("retry-after")?.trim();
  if (ra) {
    if (/^\d+(\.\d+)?$/.test(ra)) return { ms: limitar(Number(ra) * 1000) + folga, fonte: "Retry-After" };
    const quando = Date.parse(ra);
    if (Number.isFinite(quando)) {
      const agoraPortal = Date.parse(cabecalhos.get("date") ?? "");
      const ms = quando - (Number.isFinite(agoraPortal) ? agoraPortal : Date.now());
      return { ms: limitar(ms) + folga, fonte: "Retry-After" };
    }
  }
  const reset = segundosAteReset(cabecalhos.get("x-ratelimit-reset"));
  if (reset !== null && reset > 0) return { ms: limitar(reset * 1000) + folga, fonte: "X-RateLimit-Reset" };
  return { ms: backoff(seguidos, baseMs, 60_000), fonte: `backoff, ${seguidos}º 429 sem cabeçalho de espera` };
}

/** Uma espera anunciada pelo portal fica entre 0,5 s e 5 min (defesa contra valores absurdos). */
function limitar(ms: number): number {
  return Math.min(300_000, Math.max(500, Math.ceil(ms)));
}
