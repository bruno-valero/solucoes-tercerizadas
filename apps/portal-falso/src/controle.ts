/**
 * Controle da simulação: avançar o relógio, injetar falhas, mudar a conta e os dados, ler o estado.
 * Uso programático (`portal.controle`) e HTTP (`/_controle/...`, fora do prefixo da API do portal).
 *
 * Rotas HTTP (corpo e resposta em JSON; nomes de falhas e ações em snake_case):
 *   GET    /_controle/estado
 *   POST   /_controle/avancar                 { ms } ou { minutos } ou { horas }
 *   POST   /_controle/conta                   { liberado?, encerrado?, ativada? }
 *   POST   /_controle/configuracao            { limiteRequisicoes?: {max, janelaMs}, limiteLogin?, tokenTtlMs?,
 *                                               efeitoConta?: {v2?, renovar?}, retryAfter?: boolean,
 *                                               janelaVariavel?: {minMs, maxMs, mudaACadaMs} | null }
 *                                             `janelaVariavel` faz a janela do limite de /v2 variar entre
 *                                             minMs e maxMs, mudando a cada `mudaACadaMs` (ex.: 2000, 13000,
 *                                             60000; observado no real: ~2 s a ~13 s, limite sempre 40);
 *                                             `null` volta à janela fixa de `limiteRequisicoes`. Com a variável
 *                                             ligada, só o `max` de `limiteRequisicoes` vale (o `janelaMs` não).
 *   GET    /_controle/falhas
 *   POST   /_controle/falhas/{nome}           { alvo?, requisicoes?, duracaoMs?, probabilidade?, ... }
 *   DELETE /_controle/falhas/{nome}           (ou POST .../{nome}/desligar)
 *   DELETE /_controle/falhas                  (desliga todas)
 *   POST   /_controle/sessoes/invalidar       { manterTokens? }
 *   POST   /_controle/dados/{acao}            status_novo | remover_entrega | ocorrencia_retroativa |
 *                                             ocorrencia_futura | atraso_visibilidade | mudanca_silenciosa |
 *                                             ocorrencia_no_meio | criar_entrega
 *                                             (ocorrencia_retroativa/futura: { variante?: "i4" | "agora" };
 *                                              atraso_visibilidade: { atrasoMs? };
 *                                              ocorrencia_no_meio: { codigo?, tipo?, apos? }: insere uma
 *                                              ocorrência entre duas existentes, sem mudar a última nem
 *                                              `atualizado_em`; a lista não muda, só o detalhe)
 *   POST   /_controle/dados/desfazer          { id? }  (sem id, desfaz todas). A entrega volta com
 *                                             `atualizado_em` = horário do desfazer (veja `Simulacao.desfazer`).
 *
 * Falhas (todas aceitam `alvo`, `requisicoes`, `duracaoMs` e `probabilidade`):
 *   - erro_429: 429 `limite_requisicoes` (`limite_excedido` no login).
 *   - manutencao_503: 503 em HTML (página de manutenção; INFERIDO do bundle, nunca recebido).
 *   - servico_indisponivel_503: 503 em JSON `{"erro":"servico_indisponivel","mensagem":...}`. OBSERVADO: em
 *     /v2/entregas e no detalhe, intermitente (16% das requisições num período) e curado por retentativa.
 *     HIPÓTESE: o texto da mensagem e os cabeçalhos X-RateLimit-* na resposta. Probabilidade padrão 1;
 *     use `probabilidade: 0.16` para imitar o padrão.
 *   - erro_500: 500 `{"erro":"erro_interno","mensagem":...}` (OBSERVADO na lista e no detalhe). Padrão 0,5. Com `codigo`, só o detalhe dessa entrega falha.
 *   - rota_inexistente: a rota alvo responde o 404 `{"detail":"Not Found"}` do framework (OBSERVADO para
 *     rota que não existe), sem X-RateLimit-*: simula a remoção de uma versão. Vale antes de limite e login.
 *   - cliente_nao_suportado: toda requisição afetada responde `400 cliente_nao_suportado` (como o real faz
 *     com um `X-RC-Client` diferente do esperado); simula a exigência de outro valor de cliente.
 *   - envelope_sem_itens: a lista responde 200 sem `itens` e sem `total` (o envelope mudou). Só vale na lista.
 *   - descontinuacao: as respostas da rota alvo ganham `Deprecation` e `Sunset` (`deprecation` e `sunset`
 *     nas opções; padrão `true` e `Thu, 31 Dec 2026 23:59:59 GMT`) e seguem funcionando. HIPÓTESE: o real
 *     nunca mandou esses cabeçalhos (a sonda de versões não viu nenhum).
 *   - painel_divergente: `/v2/painel/resumo` soma `delta` (padrão 1) à contagem de `status` (padrão
 *     `entregue`) em `por_status`; a lista e o detalhe não mudam. Para testar a conferência com o painel (I10).
 *   - json_truncado, latencia, campo_novo: veja `falhas.ts`.
 */
import type { Contexto } from "./contexto.ts";
import { formatarDataHora } from "./datas.ts";
import type { ConfigLimite, JanelaVariavel } from "./limitador.ts";
import type { ConfigConta, EfeitoConta } from "./opcoes.ts";
import type { EstadoFalha, OpcoesFalha } from "./falhas.ts";
import { serializarDetalhe, type Registro } from "./modelo.ts";
import { ErroControle, type Mutacao, type VarianteAtualizado } from "./simulacao.ts";

export interface EstadoPortal {
  agora: string;
  agoraSimulada: string;
  modoRelogio: "manual" | "automatico";
  /** Tempo do protocolo: `real` (anda sozinho) ou `manual` (só `avancar`). */
  protocoloRelogio: "real" | "manual";
  entregas: number;
  emAndamento: number;
  porStatus: Record<string, number>;
  sessoesAtivas: number;
  conta: Pick<ConfigConta, "liberado" | "encerrado" | "ativada">;
  falhas: EstadoFalha[];
  mudancas: Mutacao[];
  requisicoes: Record<string, number>;
  limiteRequisicoes: ConfigLimite;
  /** Janela variável do limite de /v2 (`null` = janela fixa). */
  janelaVariavel: JanelaVariavel | null;
  /** Duração (ms) da janela que abriria agora: a fixa ou a sorteada para o período atual. */
  janelaAtualMs: number;
  limiteLogin: ConfigLimite;
  tokenTtlMs: number;
  efeitoConta: EfeitoConta;
  retryAfter: boolean;
}

export interface Controle {
  /** Avança o relógio em `ms` e leva a simulação até lá (entregas novas e novas ocorrências). */
  avancar(ms: number): void;
  estado(): EstadoPortal;
  /** Todas as entregas como o detalhe da API as mostra (cópias). */
  entregas(): Record<string, unknown>[];
  entrega(codigo: string): Record<string, unknown> | undefined;
  /** Registra uma entrega nova agora. */
  criarEntrega(): Record<string, unknown>;
  conta: { definir(mudancas: Partial<Pick<ConfigConta, "liberado" | "encerrado" | "ativada">>): void };
  configurar(mudancas: {
    limiteRequisicoes?: ConfigLimite;
    limiteLogin?: ConfigLimite;
    tokenTtlMs?: number;
    efeitoConta?: Partial<EfeitoConta>;
    retryAfter?: boolean;
    /** Liga a janela variável do limite de /v2; `null` a desliga. */
    janelaVariavel?: JanelaVariavel | null;
  }): void;
  falhas: {
    ativar(nome: string, opcoes?: OpcoesFalha): EstadoFalha;
    desligar(nome: string): boolean;
    desligarTodas(): void;
    estado(): EstadoFalha[];
  };
  sessoes: { invalidarTodas(opcoes?: { manterTokens?: boolean }): number; total(): number };
  dados: {
    statusNovo(p?: { codigo?: string; status?: string; tipo?: string; descricao?: string }): Mutacao;
    removerEntrega(p?: { codigo?: string }): Mutacao;
    ocorrenciaRetroativa(p?: { codigo?: string; tipo?: string; retroativoMs?: number; variante?: VarianteAtualizado }): Mutacao;
    ocorrenciaFutura(p?: { codigo?: string; tipo?: string; futuroMs?: number; variante?: VarianteAtualizado }): Mutacao;
    atrasoVisibilidade(p?: { codigo?: string; tipo?: string; atrasoMs?: number }): Mutacao;
    mudancaSilenciosa(p?: { codigo?: string; campo?: string; valor?: unknown }): Mutacao;
    ocorrenciaNoMeio(p?: { codigo?: string; tipo?: string; apos?: number }): Mutacao;
    desfazer(id: number): Mutacao;
    desfazerTodas(): Mutacao[];
  };
}

export function criarControle(ctx: Contexto): Controle {
  const { sim, relogio } = ctx;
  const copia = (r: Registro) => serializarDetalhe(r);
  return {
    avancar(ms) {
      relogio.avancar(ms);
      ctx.sincronizar();
    },
    estado() {
      ctx.sincronizar();
      const porStatus: Record<string, number> = {};
      let emAndamento = 0;
      for (const r of sim.registros.values()) {
        porStatus[r.status] = (porStatus[r.status] ?? 0) + 1;
        if (r.proximaEm !== null) emAndamento++;
      }
      return {
        agora: formatarDataHora(relogio.agora()),
        agoraSimulada: formatarDataHora(relogio.agoraSim()),
        modoRelogio: relogio.modo,
        protocoloRelogio: relogio.protocolo,
        entregas: sim.registros.size,
        emAndamento,
        porStatus,
        sessoesAtivas: ctx.sessoes.total(),
        conta: { liberado: ctx.conta.liberado, encerrado: ctx.conta.encerrado, ativada: ctx.conta.ativada },
        falhas: ctx.falhas.estado(),
        mudancas: sim.mudancasAtivas(),
        requisicoes: { ...ctx.contadores },
        limiteRequisicoes: { ...ctx.limiteApi.config },
        janelaVariavel: ctx.limiteApi.janelaVariavel,
        janelaAtualMs: ctx.limiteApi.janelaAtualMs(),
        limiteLogin: { ...ctx.limiteLogin.config },
        tokenTtlMs: ctx.sessoes.ttlTokenMs,
        efeitoConta: { ...ctx.efeitoConta },
        retryAfter: ctx.retryAfter,
      };
    },
    entregas() {
      ctx.sincronizar();
      return [...sim.registros.values()].map(copia);
    },
    entrega(codigo) {
      ctx.sincronizar();
      const r = sim.obter(codigo);
      return r ? copia(r) : undefined;
    },
    criarEntrega() {
      ctx.sincronizar();
      return copia(sim.criarAgora());
    },
    conta: {
      definir(m) {
        for (const [k, v] of Object.entries(m)) {
          if (typeof v === "boolean") ctx.conta[k as "liberado" | "encerrado" | "ativada"] = v;
        }
      },
    },
    configurar(m) {
      if (m.limiteRequisicoes) {
        ctx.limiteApi.config = { ...m.limiteRequisicoes };
        ctx.limiteApi.reiniciar();
      }
      if (m.janelaVariavel !== undefined) {
        if (m.janelaVariavel !== null && (typeof m.janelaVariavel !== "object")) {
          throw new ErroControle(400, "janelaVariavel precisa ser {minMs, maxMs, mudaACadaMs} ou null.");
        }
        ctx.limiteApi.definirJanelaVariavel(m.janelaVariavel);
      }
      if (m.limiteLogin) {
        ctx.limiteLogin.config = { ...m.limiteLogin };
        ctx.limiteLogin.reiniciar();
      }
      if (m.tokenTtlMs !== undefined) ctx.sessoes.definirTtlToken(m.tokenTtlMs);
      if (m.efeitoConta) {
        const v2 = m.efeitoConta.v2;
        if (v2 !== undefined && v2 !== "normal" && v2 !== "vazio" && v2 !== "403") {
          throw new ErroControle(400, `efeitoConta.v2 inválido: ${String(v2)}.`);
        }
        ctx.efeitoConta = { ...ctx.efeitoConta, ...m.efeitoConta };
      }
      if (m.retryAfter !== undefined) ctx.retryAfter = m.retryAfter === true;
    },
    falhas: {
      ativar: (nome, opcoes) => ctx.falhas.ativar(nome, opcoes),
      desligar: (nome) => ctx.falhas.desligar(nome),
      desligarTodas: () => ctx.falhas.desligarTodas(),
      estado: () => ctx.falhas.estado(),
    },
    sessoes: {
      invalidarTodas: (opcoes) => ctx.sessoes.invalidarTodas(opcoes),
      total: () => ctx.sessoes.total(),
    },
    dados: {
      statusNovo: (p) => (ctx.sincronizar(), sim.statusNovo(p)),
      removerEntrega: (p) => (ctx.sincronizar(), sim.removerEntrega(p)),
      ocorrenciaRetroativa: (p) => (ctx.sincronizar(), sim.ocorrenciaComData("ocorrencia_retroativa", p)),
      ocorrenciaFutura: (p) => (ctx.sincronizar(), sim.ocorrenciaComData("ocorrencia_futura", p)),
      atrasoVisibilidade: (p) => (ctx.sincronizar(), sim.atrasoVisibilidade(p)),
      mudancaSilenciosa: (p) => (ctx.sincronizar(), sim.mudancaSilenciosa(p)),
      ocorrenciaNoMeio: (p) => (ctx.sincronizar(), sim.ocorrenciaNoMeio(p)),
      desfazer: (id) => sim.desfazer(id),
      desfazerTodas: () => sim.desfazerTodas(),
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export interface RespostaControle {
  status: number;
  corpo: unknown;
}

const ok = (corpo: unknown = { ok: true }): RespostaControle => ({ status: 200, corpo });

/** Trata uma requisição a `/_controle/...`. `caminho` já vem sem o prefixo (`/falhas/erro_500`). */
export function tratarControleHttp(
  controle: Controle,
  metodo: string,
  caminho: string,
  corpo: Record<string, unknown>,
): RespostaControle {
  const partes = caminho.split("/").filter(Boolean);
  const [recurso, nome, extra] = partes;
  try {
    if (recurso === "estado" && metodo === "GET") return ok(controle.estado());
    if (recurso === "avancar" && metodo === "POST") {
      const ms = Number(corpo.ms ?? 0) + Number(corpo.minutos ?? 0) * 60_000 + Number(corpo.horas ?? 0) * 3_600_000;
      controle.avancar(ms);
      return ok({ ok: true, agoraSimulada: controle.estado().agoraSimulada });
    }
    if (recurso === "conta" && metodo === "POST") {
      controle.conta.definir(corpo);
      return ok(controle.estado().conta);
    }
    if (recurso === "configuracao" && metodo === "POST") {
      controle.configurar(corpo);
      return ok();
    }
    if (recurso === "falhas") {
      if (!nome && metodo === "GET") return ok(controle.falhas.estado());
      if (!nome && metodo === "DELETE") return (controle.falhas.desligarTodas(), ok());
      if (nome && metodo === "POST" && !extra) return ok(controle.falhas.ativar(nome, corpo as OpcoesFalha));
      if (nome && (metodo === "DELETE" || (metodo === "POST" && extra === "desligar"))) {
        return ok({ ok: true, estavaAtiva: controle.falhas.desligar(nome) });
      }
    }
    if (recurso === "sessoes" && nome === "invalidar" && metodo === "POST") {
      return ok({ ok: true, invalidadas: controle.sessoes.invalidarTodas({ manterTokens: corpo.manterTokens === true }) });
    }
    if (recurso === "dados" && metodo === "POST") {
      const p = corpo as Record<string, never>;
      switch (nome) {
        case "status_novo":
          return ok(controle.dados.statusNovo(p));
        case "remover_entrega":
          return ok(controle.dados.removerEntrega(p));
        case "ocorrencia_retroativa":
          return ok(controle.dados.ocorrenciaRetroativa(p));
        case "ocorrencia_futura":
          return ok(controle.dados.ocorrenciaFutura(p));
        case "atraso_visibilidade":
          return ok(controle.dados.atrasoVisibilidade(p));
        case "mudanca_silenciosa":
          return ok(controle.dados.mudancaSilenciosa(p));
        case "ocorrencia_no_meio":
          return ok(controle.dados.ocorrenciaNoMeio(p));
        case "criar_entrega":
          return ok(controle.criarEntrega());
        case "desfazer":
          return ok(corpo.id === undefined ? controle.dados.desfazerTodas() : controle.dados.desfazer(Number(corpo.id)));
      }
    }
    return { status: 404, corpo: { erro: "nao_encontrado", mensagem: "Rota de controle desconhecida." } };
  } catch (e) {
    if (e instanceof ErroControle) return { status: e.status, corpo: { erro: "controle", mensagem: e.message } };
    if (e instanceof RangeError) return { status: 400, corpo: { erro: "controle", mensagem: e.message } };
    throw e;
  }
}
