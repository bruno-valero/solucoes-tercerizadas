/**
 * Cliente HTTP de baixo nível do portal: `PORTAL_URL` + `/api/_` + caminho.
 *
 * Toda tentativa passa pelo `Limitador`. Política de retentativa:
 * - 429: espera `Retry-After` (teto 1 h); sem ele, `X-RateLimit-Reset` (teto 60 s); sem nenhum,
 *   backoff exponencial com jitter. A pausa é aplicada ao limitador ANTES de liberar a fila, então
 *   vale para todas as requisições. Rotas com `repetir429: false` (o login) recebem o 429 de volta,
 *   porque lá ele significa `limite_excedido`.
 * - 5xx, rede, timeout, 2xx com JSON inválido (truncado): retentativa com backoff, até
 *   `tentativas`; depois, `ErroPortal`. O 503 em HTML (manutenção) é tratado sem exigir JSON.
 *   Um 5xx com `Retry-After` (ex.: 503 de manutenção) espera o que o portal pediu (teto de 1 h),
 *   e a pausa vale para todas as requisições, como no 429.
 * - Os demais status (2xx, 3xx, 4xx) voltam para quem chamou, que decide o que significam.
 *
 * Saúde da rota: 2xx e 404 de entrega inexistente (`nao_encontrado`) contam como `ok`; 3xx e os demais 4xx como `falhando`; 401 e 403 não
 * mexem na saúde (são sessão e conta, tratados por quem chamou); 429 é `limitada`.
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
import { codigoErro, ErroEncerrando, ErroPortal, truncar, type TipoFalha } from "./erros.ts";
import type { Limitador } from "./limitador.ts";
import { segundosAteReset } from "./limitador.ts";
import type { Log } from "./log.ts";
import { ehRotaInexistente, ROTAS_DE_DADOS, type VigiaPortal } from "./mudanca.ts";
import type { RotaSaude, Telemetria } from "./telemetria.ts";
import { backoff, dormir, duracao } from "./tempo.ts";

export const USER_AGENT = "rotacerta-sync/0.1";
const NOME_COOKIE = "rc_rt";
/** Teto de uma espera pedida pelo portal com `Retry-After`. */
export const MAX_RETRY_AFTER_MS = 3_600_000;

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
  /** Prazo desta requisição. Padrão: o do cliente. */
  timeoutMs?: number;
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
  /** A resposta tinha cookie `rc_rt` novo. */
  trouxeCookie: boolean;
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
  /** Encerramento: as esperas terminam e nenhuma tentativa nova começa. */
  sinal?: AbortSignal;
  /** Valor do `X-RC-Client` (`PORTAL_CLIENTE`). Padrão `portal-web/3.4.1`. */
  cliente?: string;
  /** Detector de mudança técnica (mudanca.ts). */
  vigia?: VigiaPortal;
  antesDaTentativa?: () => Promise<void>;
}

type Tentativa =
  | { tipo: "resposta"; resposta: RespostaPortal; jsonOk: boolean; html: boolean; espera429?: { ms: number; fonte: string }; espera5xx?: number }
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
  readonly #sinal: AbortSignal | undefined;
  readonly #cliente: string;
  readonly #vigia: VigiaPortal | undefined;
  readonly #antesDaTentativa: (() => Promise<void>) | undefined;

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
    this.#sinal = opcoes.sinal;
    this.#cliente = opcoes.cliente ?? CLIENTE_PORTAL;
    this.#vigia = opcoes.vigia;
    this.#antesDaTentativa = opcoes.antesDaTentativa;
  }

  get limitador(): Limitador {
    return this.#limitador;
  }

  async requisitar(p: PedidoPortal): Promise<RespostaPortal> {
    const maxFalhas = p.tentativas ?? this.#tentativas;
    let falhas = 0;
    let seguidos429 = 0;
    for (;;) {
      if (this.#sinal?.aborted) throw new ErroEncerrando();
      const t = await this.#limitador.executar(() => this.#tentar(p, seguidos429 + 1));

      let falha: { tipo: TipoFalha; detalhe: string; status?: number } | undefined;
      if (t.tipo === "falha") {
        falha = { tipo: t.falha, detalhe: t.detalhe };
      } else {
        const r = t.resposta;
        if (r.status === 429) {
          this.#telemetria.incrementar("erros_429");
          await this.#telemetria.limitada(p.rota, `429 ${codigoErro(r.corpo) ?? ""}`.trim());
          if (!t.espera429) return r; // repetir429: false (login): quem chamou decide
          seguidos429++;
          if (seguidos429 > this.#max429) {
            throw new ErroPortal(p.rota, "limite", `${seguidos429} respostas 429 seguidas em ${p.rota}`, 429);
          }
          // A pausa já foi aplicada ao limitador dentro da tentativa; aqui só se espera a vez.
          this.#log("http", `429 em ${p.rota}: aguardando ${duracao(t.espera429.ms)} (${t.espera429.fonte})`);
          continue;
        }
        if (r.status === 503 && t.html) {
          falha = { tipo: "manutencao", detalhe: "503 em HTML (manutenção)", status: 503 };
        } else if (r.status >= 500) {
          falha = { tipo: "http_5xx", detalhe: `${r.status} ${codigoErro(r.corpo) ?? (t.html ? "(HTML)" : "")}`.trim(), status: r.status };
        } else if (r.status >= 200 && r.status < 300 && !t.jsonOk) {
          falha = { tipo: "json_invalido", detalhe: `${r.status} com corpo que não é JSON válido (truncado?)`, status: r.status };
        } else {
          await this.#registrarSaude(p.rota, r);
          await this.#observar(p.rota, r);
          return r;
        }
      }

      falhas++;
      this.#telemetria.incrementar(`erros_${falha.tipo}`);
      await this.#telemetria.falha(p.rota, falha.detalhe);
      if (falhas >= maxFalhas) {
        throw new ErroPortal(p.rota, falha.tipo, `${p.rota}: ${falha.detalhe} (${falhas} tentativa(s))`, falha.status);
      }
      const pedido = t.tipo === "resposta" ? t.espera5xx : undefined;
      const ms = pedido ?? backoff(falhas, this.#backoffBaseMs, this.#backoffTetoMs);
      this.#log("http", `${falha.detalhe} em ${p.rota}: nova tentativa em ${duracao(ms)}${pedido !== undefined ? " (Retry-After)" : ""} (${falhas + 1}/${maxFalhas})`);
      await dormir(ms, this.#sinal);
    }
  }

  /**
   * Sinais estruturais para o detector de mudança técnica. Só respostas da APLICAÇÃO chegam aqui
   * (indisponibilidade é retentada acima e nunca vira sinal). As rotas de dados declaram "normal"
   * depois de validar o corpo (portal.ts / sincronizador.ts); as demais, aqui, num 2xx.
   */
  async #observar(rota: RotaSaude, r: RespostaPortal): Promise<void> {
    if (!this.#vigia) return;
    try {
      const codigo = codigoErro(r.corpo);
      if (r.status === 400 && codigo === "cliente_nao_suportado") {
        await this.#vigia.sinal(rota, { codigo: "cliente_nao_suportado", status: 400, evidencia: `400 ${codigo}` });
      } else if (r.status === 404 && ROTAS_DE_DADOS.includes(rota) && ehRotaInexistente(r.corpo) && this.#vigia.jaRespondeu(rota)) {
        await this.#vigia.sinal(rota, { codigo: "rota_inexistente", status: 404, evidencia: '404 {"detail": "Not Found"}' });
      } else if (r.status >= 200 && r.status < 300 && !ROTAS_DE_DADOS.includes(rota)) {
        await this.#vigia.normal(rota);
      }
    } catch (e) {
      this.#log("banco", `não consegui registrar o sinal de mudança técnica: ${(e as Error).message}`);
    }
  }

  /** 404 estrutural degrada a rota sem avançar seu último sucesso. */
  async #registrarSaude(rota: RotaSaude, r: RespostaPortal): Promise<void> {
    if ((r.status >= 200 && r.status < 300) || (rota === "detalhe" && r.status === 404 && codigoErro(r.corpo) === "nao_encontrado")) {
      return this.#telemetria.sucesso(rota, r.latenciaMs);
    }
    if (r.status === 401 || r.status === 403) return;
    await this.#telemetria.falha(rota, `${r.status} ${codigoErro(r.corpo) ?? ""}`.trim());
  }

  async #tentar(p: PedidoPortal, n429: number): Promise<Tentativa> {
    await this.#antesDaTentativa?.();
    const cabecalhos: Record<string, string> = {
      Accept: "application/json",
      "X-RC-Client": this.#cliente,
      "User-Agent": USER_AGENT,
    };
    if (p.token) cabecalhos.Authorization = `Bearer ${p.token}`;
    const cookie = p.cookie?.();
    if (cookie) cabecalhos.Cookie = `${NOME_COOKIE}=${cookie}`;
    if (p.corpo !== undefined) cabecalhos["Content-Type"] = "application/json";

    this.#telemetria.incrementar("requisicoes");
    const timeoutMs = p.timeoutMs ?? this.#timeoutMs;
    const inicio = Date.now();
    let res: Response;
    try {
      res = await fetch(this.#base + p.caminho, {
        method: p.metodo,
        headers: cabecalhos,
        ...(p.corpo !== undefined ? { body: JSON.stringify(p.corpo) } : {}),
        redirect: "manual",
        // Cobre também a leitura do corpo. O encerramento NÃO aborta a requisição em andamento:
        // abortar uma renovação no meio perderia o cookie recém-trocado.
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      return falhaDeRede(e, timeoutMs);
    }
    this.#limitador.observar(res.headers);

    // 429 que será repetido: pausa o limitador AGORA, antes de liberar a fila para a próxima.
    let espera: ReturnType<typeof espera429> | undefined;
    if (res.status === 429 && p.repetir429 !== false) {
      espera = espera429(res.headers, n429, this.#backoffBaseMs);
      if (espera.limitado) this.#log("http", `Retry-After de ${espera.pedidoS} s acima do teto: esperando ${duracao(espera.ms)}`);
      this.#limitador.pausar(espera.ms);
    }

    // 5xx com Retry-After (manutenção): o portal pediu para esperar; pausa todas as requisições.
    let espera5xx: number | undefined;
    if (res.status >= 500) {
      const ra = retryAfterMs(res.headers);
      if (ra) {
        if (ra.limitado) this.#log("http", `Retry-After de ${ra.pedidoS} s acima do teto: esperando ${duracao(ra.ms)}`);
        espera5xx = ra.ms;
        this.#limitador.pausar(ra.ms);
      }
    }

    const novo = extrairCookie(res.headers.getSetCookie());
    if (novo && p.aoReceberCookie) await p.aoReceberCookie(novo.valor, novo.maxAgeS);
    await this.#vigia?.cabecalhos(p.rota, res.headers).catch(() => {});

    let texto: string;
    try {
      texto = await res.text();
    } catch (e) {
      return falhaDeRede(e, timeoutMs, "corpo interrompido");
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
      ...(espera ? { espera429: { ms: espera.ms, fonte: espera.fonte } } : {}),
      ...(espera5xx !== undefined ? { espera5xx } : {}),
      resposta: {
        status: res.status,
        corpo,
        cabecalhos: res.headers,
        dataPortalMs: Number.isFinite(data) ? data : null,
        recebidaEmMs,
        latenciaMs: recebidaEmMs - inicio,
        trouxeCookie: novo !== null,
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
  const motivo = truncar(String(causa?.code ?? causa?.message ?? (e as Error)?.message ?? "?"), 120);
  return { tipo: "falha", falha: "rede", detalhe: `${contexto} (${motivo})` };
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
 * Quanto esperar depois de um 429: `Retry-After` (segundos ou data HTTP; teto de 1 h), senão
 * `X-RateLimit-Reset` (teto de 60 s), senão backoff exponencial com jitter. Mais uma folga de até 250 ms.
 * `limitado` indica que o `Retry-After` pedido passou do teto (vai para o log).
 */
export function espera429(
  cabecalhos: Headers,
  seguidos: number,
  baseMs: number,
): { ms: number; fonte: string; limitado?: boolean; pedidoS?: number } {
  const ra = retryAfterMs(cabecalhos);
  if (ra) return { ...ra, fonte: "Retry-After" };
  const reset = segundosAteReset(cabecalhos.get("x-ratelimit-reset"));
  if (reset !== null && reset > 0) return { ms: Math.max(500, Math.ceil(reset * 1000)) + Math.round(Math.random() * 250), fonte: "X-RateLimit-Reset" };
  return { ms: backoff(seguidos, baseMs, 60_000), fonte: `backoff, ${seguidos}º 429 sem cabeçalho de espera` };
}

/**
 * `Retry-After` em ms (segundos ou data HTTP, medida contra o `Date` do portal), entre 500 ms e o
 * teto de 1 h, mais uma folga de até 250 ms. `null` se ausente ou ilegível. `limitado`: o pedido
 * passou do teto (vai para o log).
 */
export function retryAfterMs(cabecalhos: Headers): { ms: number; limitado: boolean; pedidoS: number } | null {
  const ra = cabecalhos.get("retry-after")?.trim();
  if (!ra) return null;
  let pedidoMs: number | null = null;
  if (/^\d+(\.\d+)?$/.test(ra)) pedidoMs = Number(ra) * 1000;
  else {
    const quando = Date.parse(ra);
    if (Number.isFinite(quando)) {
      const agoraPortal = Date.parse(cabecalhos.get("date") ?? "");
      pedidoMs = quando - (Number.isFinite(agoraPortal) ? agoraPortal : Date.now());
    }
  }
  if (pedidoMs === null) return null;
  const folga = Math.round(Math.random() * 250);
  const ms = Math.min(MAX_RETRY_AFTER_MS, Math.max(500, Math.ceil(pedidoMs)));
  return { ms: ms + folga, limitado: pedidoMs > MAX_RETRY_AFTER_MS, pedidoS: Math.round(pedidoMs / 1000) };
}
