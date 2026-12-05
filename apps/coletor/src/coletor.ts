/**
 * Laço principal do coletor: guardas → sessão → conta → laço de trabalho. Cada volta do laço faz
 * UMA unidade de trabalho do `Sincronizador` (página da carga, ciclo do incremental ou um detalhe),
 * em série: modo `carga` durante a fase A, `operando` depois.
 *
 * O processo NUNCA sai por causa do portal: falha transitória → backoff; conta fechada → espera;
 * credenciais recusadas ou identidade errada → parado (vivo, sem requisições, com o motivo, e SEM
 * segurar o advisory lock). Sair causaria um laço de reinícios (o Compose reinicia o coletor) e de logins.
 *
 * O lock é conferido antes de cada tentativa HTTP e antes de aplicar a resposta da sincronização.
 * Ao readquiri-lo, o laço concilia a sessão e relê o ponto de retomada no banco.
 */
import type { Conexao } from "@rotacerta/banco";
import type { Config } from "./config.ts";
import { ErroConta, ErroCredenciais, ErroEncerrando, ErroIdentidade, ErroLockPerdido, ErroLoginBloqueado, ErroPortal } from "./erros.ts";
import { EstadoColetor } from "./estado.ts";
import { adquirirLock, conferirIdentidade, tentarLock, type FabricaConexaoLock, type LockColetor } from "./guardas.ts";
import { ClientePortal, type OpcoesCliente } from "./http.ts";
import { Limitador, type OpcoesLimitador } from "./limitador.ts";
import type { Log } from "./log.ts";
import { Portal, type EstadoConta } from "./portal.ts";
import { Sessao, type OpcoesSessao } from "./sessao.ts";
import { Sincronizador, type OpcoesSincronizador } from "./sincronizador.ts";
import { VigiaPortal, type OpcoesVigia } from "./mudanca.ts";
import { Telemetria, type OpcoesTelemetria } from "./telemetria.ts";
import { backoff, dormir, duracao, hora } from "./tempo.ts";

export interface Intervalos {
  /** Espera máxima sem trabalho (também o prazo para atender um pedido da interface). Padrão 1 s. */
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
  /** Cria a conexão dedicada do advisory lock (ver `guardas.ts`). */
  conexaoLock: FabricaConexaoLock;
  config: Config;
  log: Log;
  sinal: AbortSignal;
  intervalos?: Partial<Intervalos>;
  http?: Partial<Omit<OpcoesCliente, "baseUrl" | "sinal">>;
  limitador?: Omit<OpcoesLimitador, "sinal">;
  sessao?: Partial<Omit<OpcoesSessao, "login" | "senha" | "antesDeAutenticar" | "aoAutenticar">>;
  telemetria?: OpcoesTelemetria;
  sincronizador?: OpcoesSincronizador;
  vigia?: OpcoesVigia;
}

const PADRAO: Intervalos = { cicloMs: 1_000, contaMs: 60_000, esperaMs: 60_000, lockMs: 5_000, erroBaseMs: 2_000, erroTetoMs: 60_000 };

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

/** Erro de configuração detectável sem banco e sem portal, ou `null`. */
function erroDeConfiguracao(config: Config): string | null {
  if (!config.portalUrl) return "PORTAL_URL ausente ou inválida; nenhuma requisição foi feita";
  if (!config.credenciaisPreenchidas) return "RC_LOGIN ou RC_SENHA vazios: preencha o .env e reinicie; nenhuma requisição foi feita";
  return null;
}

export async function executarColetor(o: OpcoesColetor): Promise<void> {
  const { sql, config, log, sinal, conexaoLock } = o;
  const iv: Intervalos = { ...PADRAO, ...o.intervalos };
  log(
    "coletor",
    `iniciando (portal ${config.portalUrl ?? "não configurado"}; rotas de dados em ${config.prefixoDados}; X-RC-Client ${config.clientePortal})`,
  );
  const estado = new EstadoColetor(sql, log);

  // --- 1. configuração, ANTES do lock --------------------------------------------------------
  const motivoConfig = erroDeConfiguracao(config);
  if (motivoConfig) {
    // Grava o "parado" só se nenhum outro coletor estiver ativo, e solta o lock na hora:
    // um coletor mal configurado não apaga o modo do correto nem o impede de rodar.
    const l = await tentarLock(conexaoLock);
    if (l) {
      try {
        await estado.definirModo("parado", motivoConfig);
      } finally {
        await l.liberar();
      }
    } else {
      log("coletor", `parado: ${motivoConfig} (outro coletor está ativo; o modo dele no banco não foi alterado)`);
    }
    return ocioso(sinal);
  }
  const portalUrl = config.portalUrl as string;

  // --- 2. lock ---------------------------------------------------------------------------------
  let lock: LockColetor | null = await adquirirLock(conexaoLock, log, { intervaloMs: iv.lockMs, sinal });
  if (!lock) return;
  const telemetria = new Telemetria(sql, log, o.telemetria);

  /** Entra em `parado` e solta o lock; o processo fica ocioso até o encerramento. */
  const parar = async (motivo: string) => {
    await estado.definirModo("parado", motivo);
    await lock?.liberar();
    lock = null;
    log("guarda", "lock liberado: um coletor bem configurado pode assumir");
    await ocioso(sinal);
  };

  try {
    // --- 3. identidade (só confere; grava no primeiro login ou renovação) --------------------
    const id = await conferirIdentidade(sql, portalUrl, config.login, false);
    if (!id.ok) return await parar(id.motivo);
    await estado.definirModo("iniciando", null);

    // --- montagem --------------------------------------------------------------------------
    const limitador = new Limitador(log, { ...o.limitador, sinal });
    const vigia = new VigiaPortal(sql, log, o.vigia);
    await vigia.carregar();
    const verificarLock = async () => {
      if (sinal.aborted) throw new ErroEncerrando();
      if (!await lock?.verificar()) throw new ErroLockPerdido();
    };
    const cliente = new ClientePortal(
      { baseUrl: portalUrl, timeoutMs: config.timeoutMs, cliente: config.clientePortal, vigia, ...o.http, sinal, antesDaTentativa: verificarLock },
      log,
      telemetria,
      limitador,
    );
    let identidadeGravada = false;
    let precisaConciliar = false;

    /** Confere o lock; se perdido (conexão com o banco caiu), readquire e concilia a sessão. */
    const garantirLock = async () => {
      if (sinal.aborted) throw new ErroEncerrando();
      if (!await lock?.verificar()) {
        log("guarda", "o lock do coletor se perdeu (a conexão com o banco caiu?): readquirindo antes de continuar");
        await lock?.liberar();
        precisaConciliar = true;
        lock = await adquirirLock(conexaoLock, log, { intervaloMs: iv.lockMs, sinal });
        if (!lock) throw new ErroEncerrando();
        log("guarda", "lock readquirido");
      }
      if (precisaConciliar) {
        await sessao.conciliarAposLock();
        await sinc.carregar();
        estado.modo = null;
        proximaConta = 0;
        precisaConciliar = false;
      }
    };

    /** Primeiro login ou renovação bem-sucedido: grava (ou confere de novo) a identidade, de forma atômica. */
    const gravarIdentidade = async () => {
      if (identidadeGravada) return;
      const r = await conferirIdentidade(sql, portalUrl, config.login, true);
      if (!r.ok) throw new ErroIdentidade(r.motivo);
      if (r.primeira) log("guarda", `identidade do portal gravada na base (${portalUrl})`);
      identidadeGravada = true;
    };

    const sessao = new Sessao(sql, cliente, log, telemetria, {
      login: config.login,
      senha: config.senha,
      loginsPorHora: config.loginsPorHora,
      timeoutAuthMs: config.timeoutAuthMs,
      ...o.sessao,
      antesDeAutenticar: verificarLock,
      aoAutenticar: gravarIdentidade,
    });
    const portal = new Portal(cliente, sessao, log, telemetria, vigia);
    await sessao.carregar();
    const sinc = new Sincronizador(sql, portal, log, () => estado.confirmarModo("operando"), {
      modo: config.modo,
      ritmo: config.ritmoIncremental,
      prefixoDados: config.prefixoDados,
      vigia,
      margemMs: config.margemIncrementalMs,
      reconciliacaoMs: config.reconciliacaoIntervaloMs,
      ociosoMaxMs: iv.cicloMs,
      ...o.sincronizador,
      antesDeGravar: verificarLock,
    });
    await sinc.carregar();
    const trabalhando = () => estado.modo === "carga" || estado.modo === "operando";

    let proximaConta = 0;
    let falhasSeguidas = 0;

    const aplicarConta = async (c: EstadoConta) => {
      await estado.gravarConta(c.gravavel);
      if (c.encerrado) return estado.definirModo("espera", motivoConta("encerrado"));
      if (!c.liberado) return estado.definirModo("espera", motivoConta("nao_liberado"));
      if (!trabalhando()) {
        if (estado.modo === "espera") log("conta", "conta liberada de novo: retomando");
        await estado.definirModo(sinc.emCarga ? "carga" : "operando", null);
      }
    };

    async function tratarErro(e: unknown): Promise<number> {
      if (e instanceof ErroEncerrando || e instanceof ErroLockPerdido || sinal.aborted) return 0;
      if (e instanceof ErroConta) {
        await estado.definirModo("espera", motivoConta(e.codigo));
        return iv.esperaMs;
      }
      if (e instanceof ErroLoginBloqueado) {
        // Nenhuma requisição até lá; o laço só volta a olhar dentro do intervalo de espera.
        await estado.definirModo("espera", `login adiado até ${hora(e.ate)} (${e.causa})`);
        return Math.max(1_000, Math.min(iv.esperaMs, e.ate.getTime() - Date.now()));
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

    // --- laço --------------------------------------------------------------------------------
    while (!sinal.aborted) {
      let pausa = estado.modo === "espera" ? iv.esperaMs : iv.cicloMs;
      try {
        await garantirLock();
        if (!trabalhando() || Date.now() >= proximaConta) {
          const conta = await portal.estadoConta();
          await verificarLock();
          proximaConta = Date.now() + iv.contaMs;
          await gravarIdentidade(); // sessão reaproveitada sem login nem renovação
          await aplicarConta(conta);
          if (trabalhando()) pausa = 0;
        } else {
          await sessao.garantir();
          pausa = await sinc.passo();
        }
        falhasSeguidas = 0;
      } catch (e) {
        if (e instanceof ErroCredenciais) {
          return await parar("o portal recusou login e senha (credenciais_invalidas): corrija RC_LOGIN/RC_SENHA e reinicie");
        }
        if (e instanceof ErroIdentidade) return await parar(e.message);
        pausa = await tratarErro(e).catch((e2: unknown) => {
          log("coletor", `erro ao tratar uma falha (banco fora?): ${(e2 as Error)?.message ?? String(e2)}`);
          return iv.erroTetoMs;
        });
      }
      await telemetria.descarregar();
      await dormir(pausa, sinal);
    }
  } finally {
    await telemetria.descarregar();
    await lock?.liberar();
    log("coletor", "laço encerrado");
  }
}

/** Fica vivo sem fazer nada até o encerramento (modo parado). */
async function ocioso(sinal: AbortSignal): Promise<void> {
  while (!sinal.aborted) await dormir(60_000, sinal);
}
