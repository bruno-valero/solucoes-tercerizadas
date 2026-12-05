/**
 * Laço principal do coletor (entrega 6a): guardas → sessão → conta → laço que mantém a sessão
 * viva e acompanha o estado da conta. A fase A e o incremental entram na 6b, dentro de `ciclo`.
 *
 * O processo NUNCA sai por causa do portal: falha transitória → backoff; conta fechada → espera;
 * credenciais recusadas ou identidade errada → parado (vivo, sem requisições, com o motivo).
 * Sair causaria um laço de reinícios (o Compose reinicia o coletor) e de logins.
 */
import type { Conexao } from "@rotacerta/banco";
import type { Config } from "./config.ts";
import { ErroConta, ErroCredenciais, ErroLoginBloqueado, ErroPortal } from "./erros.ts";
import { EstadoColetor } from "./estado.ts";
import { adquirirLock, conferirIdentidade, type LockColetor } from "./guardas.ts";
import { ClientePortal, type OpcoesCliente } from "./http.ts";
import { Limitador, type OpcoesLimitador } from "./limitador.ts";
import type { Log } from "./log.ts";
import { Portal, type EstadoConta } from "./portal.ts";
import { Sessao, type OpcoesSessao } from "./sessao.ts";
import { Telemetria, type OpcoesTelemetria } from "./telemetria.ts";
import { backoff, dormir, duracao, hora } from "./tempo.ts";

export interface Intervalos {
  /** Entre ciclos no modo normal (renovação proativa; na 6b, o incremental). Padrão 15 s. */
  cicloMs: number;
  /** Entre consultas a /conta/estado no modo normal. Padrão 60 s. */
  contaMs: number;
  /** Entre consultas no modo de espera. Padrão 60 s. */
  esperaMs: number;
  /** Entre tentativas de obter o lock. Padrão 5 s. */
  lockMs: number;
  /** Backoff do laço depois de uma falha do portal: base e teto. Padrão 2 s e 60 s. */
  erroBaseMs: number;
  erroTetoMs: number;
}

export interface OpcoesColetor {
  sql: Conexao;
  config: Config;
  log: Log;
  sinal: AbortSignal;
  intervalos?: Partial<Intervalos>;
  http?: Partial<Omit<OpcoesCliente, "baseUrl">>;
  limitador?: OpcoesLimitador;
  sessao?: Partial<Omit<OpcoesSessao, "login" | "senha">>;
  telemetria?: OpcoesTelemetria;
}

const PADRAO: Intervalos = { cicloMs: 15_000, contaMs: 60_000, esperaMs: 60_000, lockMs: 5_000, erroBaseMs: 2_000, erroTetoMs: 60_000 };

/** Motivo legível do modo de espera para cada recusa da conta. */
export function motivoConta(codigo: string): string {
  switch (codigo) {
    case "acesso_expirado":
    case "encerrado":
      return "o período de acesso às entregas terminou (portal: acesso encerrado)";
    case "conta_nao_ativada":
      return "a conta ainda não foi ativada no portal (conta_nao_ativada)";
    case "nao_liberado":
    case "ambiente_em_preparacao":
      return "o portal está preparando o ambiente (liberado=false)";
    default:
      return `o portal recusou o acesso da conta (${codigo})`;
  }
}

export async function executarColetor(o: OpcoesColetor): Promise<void> {
  const { sql, config, log, sinal } = o;
  const iv: Intervalos = { ...PADRAO, ...o.intervalos };
  log("coletor", `iniciando (portal ${config.portalUrl ?? "não configurado"})`);

  let lock: LockColetor | null = await adquirirLock(sql, log, { intervaloMs: iv.lockMs, sinal });
  if (!lock) return;
  const telemetria = new Telemetria(sql, log, o.telemetria);
  const estado = new EstadoColetor(sql, log);
  try {
    // --- guardas, antes de qualquer requisição -------------------------------------------
    if (!config.portalUrl) {
      await estado.definirModo("parado", "PORTAL_URL ausente ou inválida; nenhuma requisição foi feita");
      return await ocioso(sinal);
    }
    if (!config.credenciaisPreenchidas) {
      await estado.definirModo("parado", "RC_LOGIN ou RC_SENHA vazios: preencha o .env e reinicie; nenhuma requisição foi feita");
      return await ocioso(sinal);
    }
    const id = await conferirIdentidade(sql, config.portalUrl, config.login, false);
    if (!id.ok) {
      await estado.definirModo("parado", id.motivo);
      return await ocioso(sinal);
    }
    await estado.definirModo("iniciando", null);

    // --- montagem --------------------------------------------------------------------------
    const limitador = new Limitador(log, o.limitador);
    const cliente = new ClientePortal({ baseUrl: config.portalUrl, timeoutMs: config.timeoutMs, ...o.http }, log, telemetria, limitador);
    const sessao = new Sessao(sql, cliente, log, telemetria, {
      login: config.login,
      senha: config.senha,
      loginsPorHora: config.loginsPorHora,
      ...o.sessao,
    });
    const portal = new Portal(cliente, sessao, log, telemetria);
    await sessao.carregar();

    let identidadeGravada = false;
    let proximaConta = 0;
    let falhasSeguidas = 0;

    const aplicarConta = async (c: EstadoConta) => {
      await estado.gravarConta(c.bruto);
      if (c.encerrado) return estado.definirModo("espera", motivoConta("encerrado"));
      if (!c.liberado) return estado.definirModo("espera", motivoConta("nao_liberado"));
      if (estado.modo !== "operando") {
        if (estado.modo === "espera") log("conta", "conta liberada de novo: retomando");
        await estado.definirModo("operando", null);
      }
    };

    // --- laço --------------------------------------------------------------------------------
    while (!sinal.aborted) {
      if (!(await lock.verificar())) {
        log("guarda", "o lock do coletor se perdeu (a conexão com o banco caiu?): readquirindo antes de continuar");
        await lock.liberar();
        lock = await adquirirLock(sql, log, { intervaloMs: iv.lockMs, sinal });
        if (!lock) break;
      }
      if (estado.modo === "parado") {
        await dormir(iv.esperaMs, sinal);
        continue;
      }

      let pausa = estado.modo === "espera" ? iv.esperaMs : iv.cicloMs;
      try {
        if (estado.modo !== "operando" || Date.now() >= proximaConta) {
          const conta = await portal.estadoConta();
          proximaConta = Date.now() + iv.contaMs;
          if (!identidadeGravada) {
            // Primeiro acesso bem-sucedido: grava (ou confere de novo) a identidade, de forma atômica.
            const r = await conferirIdentidade(sql, config.portalUrl, config.login, true);
            if (!r.ok) {
              await estado.definirModo("parado", r.motivo);
              continue;
            }
            if (r.primeira) log("guarda", `identidade do portal gravada na base (${config.portalUrl})`);
            identidadeGravada = true;
          }
          await aplicarConta(conta);
        } else {
          await sessao.garantir();
        }
        // Aqui entram, na 6b, a fase A e o incremental (só no modo operando).
        falhasSeguidas = 0;
      } catch (e) {
        pausa = await tratarErro(e).catch((e2: unknown) => {
          log("coletor", `erro ao tratar uma falha (banco fora?): ${(e2 as Error)?.message ?? String(e2)}`);
          return iv.erroTetoMs;
        });
      }
      await telemetria.descarregar();
      await dormir(pausa, sinal);
    }

    async function tratarErro(e: unknown): Promise<number> {
      if (e instanceof ErroConta) {
        await estado.definirModo("espera", motivoConta(e.codigo));
        return iv.esperaMs;
      }
      if (e instanceof ErroLoginBloqueado) {
        // Nenhuma requisição até lá; o laço só volta a olhar dentro do intervalo de espera.
        await estado.definirModo("espera", `login adiado até ${hora(e.ate)} (${e.causa})`);
        return Math.max(1_000, Math.min(iv.esperaMs, e.ate.getTime() - Date.now()));
      }
      if (e instanceof ErroCredenciais) {
        await estado.definirModo("parado", "o portal recusou login e senha (credenciais_invalidas): corrija RC_LOGIN/RC_SENHA e reinicie");
        return iv.esperaMs;
      }
      falhasSeguidas++;
      const ms = backoff(falhasSeguidas, iv.erroBaseMs, iv.erroTetoMs);
      if (e instanceof ErroPortal) {
        log("coletor", `${e.message}; o ciclo tenta de novo em ${duracao(ms)}`);
      } else {
        // Bug ou banco fora: registra e segue (o processo não sai).
        log("coletor", `erro inesperado: ${(e as Error)?.stack ?? String(e)}; nova tentativa em ${duracao(ms)}`);
      }
      return ms;
    }
  } finally {
    await telemetria.descarregar();
    await lock?.liberar();
    log("coletor", "laço encerrado");
  }
}

/** Fica vivo sem fazer nada até o encerramento (modo parado na partida). */
async function ocioso(sinal: AbortSignal): Promise<void> {
  while (!sinal.aborted) await dormir(60_000, sinal);
}
