/**
 * Rotas autenticadas do portal, sobre o cliente de baixo nível e a sessão.
 *
 * - 401 (token_expirado, sessao_invalida...) → esquece o token, renova (ou faz login) e repete UMA vez;
 * - 403 → `ErroConta` (conta encerrada ou não liberada barrando a rota; hipótese, nunca observado);
 * - 2xx validado com Zod: envelope fora do contrato → `ErroPortal` "envelope" e rota "falhando".
 */
import { ContaEstado, PainelResumo } from "@rotacerta/contratos";
import { codigoErro, ErroConta, ErroPortal } from "./erros.ts";
import type { ClientePortal, RespostaPortal } from "./http.ts";
import { ehRotaInexistente, type VigiaPortal } from "./mudanca.ts";
import type { Log } from "./log.ts";
import type { Sessao } from "./sessao.ts";
import type { RotaSaude, Telemetria } from "./telemetria.ts";

/** O mínimo de um schema Zod de que precisamos (o coletor não depende do zod diretamente). */
export interface Esquema<T> {
  safeParse(valor: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[] }[] } };
}

/** Estado da conta, sem `envio_link` (segredo: nunca em log nem no banco). */
export interface EstadoConta {
  liberado: boolean;
  encerrado: boolean;
  /**
   * Para `estado_coletor.conta_estado`: só a saída do Zod (campos conhecidos) sem `envio_link`.
   * Fora do contrato: só `liberado`, `encerrado` e a marca `formato_inesperado`.
   */
  gravavel: Record<string, unknown>;
  /** `true` se a resposta não passou no schema completo (só `liberado`/`encerrado` foram aproveitados). */
  formatoInesperado: boolean;
}

const SOMENTE_POR_STATUS = PainelResumo.pick({ por_status: true });

export class Portal {
  readonly #cliente: ClientePortal;
  readonly #sessao: Sessao;
  readonly #log: Log;
  readonly #telemetria: Telemetria;
  readonly #vigia: VigiaPortal | undefined;

  constructor(cliente: ClientePortal, sessao: Sessao, log: Log, telemetria: Telemetria, vigia?: VigiaPortal) {
    this.#cliente = cliente;
    this.#sessao = sessao;
    this.#log = log;
    this.#telemetria = telemetria;
    this.#vigia = vigia;
  }

  get sessao(): Sessao {
    return this.#sessao;
  }

  /** GET autenticado; devolve o corpo JSON (ainda não validado) de uma resposta 200. */
  async obter(rota: RotaSaude, caminho: string): Promise<unknown> {
    return (await this.obterResposta(rota, caminho)).corpo;
  }

  /**
   * GET autenticado com o relógio do portal (`Date`). `aceitar404`: devolve o 404 da APLICAÇÃO para
   * entrega inexistente (`{"erro": "nao_encontrado"}`) em vez de lançar: é o único 404 que a
   * reconciliação aceita como prova de ausência. `{"detail": "Not Found"}` é mudança técnica; 404 em
   * HTML, sem corpo ou com outro código é uma falha comum (`ErroPortal` "http").
   */
  async obterResposta(rota: RotaSaude, caminho: string, { aceitar404 = false } = {}): Promise<RespostaPortal> {
    for (let tentativa = 1; ; tentativa++) {
      const token = await this.#sessao.token();
      const r = await this.#cliente.requisitar({ rota, metodo: "GET", caminho, token });
      const codigo = codigoErro(r.corpo) ?? "";
      if (r.status === 401) {
        if (tentativa === 1) {
          this.#log("sessao", `401 ${codigo} em ${rota}: renovando a sessão e repetindo uma vez`);
          this.#sessao.invalidarToken(token);
          continue;
        }
        throw new ErroPortal(rota, "sessao", `${rota}: 401 ${codigo} mesmo depois de renovar`, 401);
      }
      if (r.status === 403) throw new ErroConta(codigo || "proibido", `${rota} recusada pela conta (403 ${codigo})`);
      // Sinais de mudança técnica: nunca são "entrega inexistente" nem falha de um item.
      if (r.status === 404 && ehRotaInexistente(r.corpo)) {
        throw new ErroPortal(rota, "mudanca", `${rota}: 404 {"detail": "Not Found"}: a rota não existe (o portal pode ter mudado de versão)`, 404);
      }
      if (r.status === 400 && codigo === "cliente_nao_suportado") {
        throw new ErroPortal(rota, "mudanca", `${rota}: 400 cliente_nao_suportado (o X-RC-Client pode ter mudado)`, 400);
      }
      if (r.status === 404 && aceitar404 && codigo === "nao_encontrado") return r;
      if (r.status !== 200) throw new ErroPortal(rota, "http", `${rota}: resposta ${r.status} ${codigo}`.trim(), r.status);
      return r;
    }
  }

  /** GET autenticado validado com um schema; envelope fora do contrato vira falha da rota. */
  async obterValidado<T>(rota: RotaSaude, caminho: string, esquema: Esquema<T>): Promise<T> {
    return this.validar(rota, await this.obter(rota, caminho), esquema);
  }

  /**
   * `GET {prefixo}/painel/resumo`, só `por_status` (I10): o resto do painel deriva das entregas e não
   * é guardado. Tolerante: um campo novo ou mudado fora de `por_status` não derruba a conferência.
   */
  async painelPorStatus(prefixo: string): Promise<Record<string, number>> {
    const corpo = await this.obter("painel", `${prefixo}/painel/resumo`);
    const { por_status } = await this.validar("painel", corpo, SOMENTE_POR_STATUS);
    await this.#vigia?.normal("painel").catch(() => {});
    return por_status;
  }

  /** Valida um corpo já obtido; envelope fora do contrato vira falha da rota. */
  async validar<T>(rota: RotaSaude, corpo: unknown, esquema: Esquema<T>): Promise<T> {
    const p = esquema.safeParse(corpo);
    if (p.success) return p.data;
    const campo = p.error.issues[0]?.path.map(String).join(".") || "(raiz)";
    await this.#telemetria.falha(rota, `envelope fora do contrato (${campo})`);
    if (rota === "lista") {
      await this.#vigia?.sinal(rota, { codigo: "envelope", status: 200, evidencia: `200 sem o envelope esperado (${campo})` }).catch(() => {});
    }
    throw new ErroPortal(rota, "envelope", `${rota}: resposta fora do contrato (campo ${campo})`);
  }

  /**
   * `GET /conta/estado`. Tolerante: se o schema completo falhar mas `liberado` e `encerrado`
   * vierem como booleanos, segue com eles (um campo novo ou mudado não pode travar o coletor).
   */
  async estadoConta(): Promise<EstadoConta> {
    const corpo = await this.obter("conta", "/conta/estado");
    if (typeof corpo !== "object" || corpo === null || Array.isArray(corpo)) {
      await this.#telemetria.falha("conta", "envelope fora do contrato");
      throw new ErroPortal("conta", "envelope", "conta/estado: resposta não é um objeto");
    }
    const p = ContaEstado.safeParse(corpo);
    if (p.success) {
      // Só campos conhecidos; envio_link é segredo e nunca vai para o banco.
      const { envio_link: _segredo, ...conhecidos } = p.data;
      return { liberado: p.data.liberado, encerrado: p.data.encerrado, gravavel: conhecidos, formatoInesperado: false };
    }
    const { liberado, encerrado } = corpo as Record<string, unknown>;
    if (typeof liberado !== "boolean" || typeof encerrado !== "boolean") {
      await this.#telemetria.falha("conta", "envelope fora do contrato (liberado/encerrado)");
      throw new ErroPortal("conta", "envelope", "conta/estado: sem liberado/encerrado booleanos");
    }
    this.#log("conta", "aviso: /conta/estado fora do contrato completo; usando só liberado e encerrado");
    return { liberado, encerrado, gravavel: { liberado, encerrado, formato_inesperado: true }, formatoInesperado: true };
  }
}
