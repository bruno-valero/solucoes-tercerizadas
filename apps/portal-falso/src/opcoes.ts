/** Opções do portal falso e os seus valores padrão. */
import { join } from "node:path";
import { validarJanelaVariavel, type ConfigLimite, type JanelaVariavel } from "./limitador.ts";
import type { OpcoesRelogio } from "./relogio.ts";

/** Raiz do repositório (este arquivo fica em `apps/portal-falso/src`). */
export const RAIZ_REPOSITORIO = join(import.meta.dirname, "..", "..", "..");

export interface ConfigConta {
  nomeEmpresa: string;
  /** `false` = o portal "está preparando o ambiente". */
  liberado: boolean;
  /** `true` = o período de acesso terminou (o login passa a responder `acesso_expirado`). */
  encerrado: boolean;
  /** `false` = o login responde `conta_nao_ativada`. */
  ativada: boolean;
  fimEm: string;
  prazoEnvioEm: string;
  envioLink: string;
  perfil: string;
  nomeResponsavel: string;
}

/** Modo de `/v2` quando a conta está encerrada ou não liberada (só vale com o efeito ligado). */
export type ModoV2Conta = "normal" | "vazio" | "403";

export interface EfeitoConta {
  /**
   * O que `encerrado=true` e `liberado=false` fazem com as rotas `/v2`:
   * - `normal` (padrão): nada, as rotas respondem como se a conta estivesse ativa (o que se viu no real);
   * - `vazio`: lista com `total: 0` e `itens: []`, painel zerado e detalhe 404;
   * - `403`: erro 403 com `acesso_expirado` (encerrado) ou `ambiente_em_preparacao` (não liberado).
   *   HIPÓTESE: esses códigos de erro são inventados; o real nunca foi observado nesses estados.
   */
  v2: ModoV2Conta;
  /** `true` = `/auth/renovar` também responde 403 (mesmos códigos, mesma hipótese). Padrão `false`. */
  renovar: boolean;
}

export interface OpcoesPortalFalso {
  /** Porta TCP. Padrão 0 (o sistema escolhe uma livre; use `url` do resultado). */
  porta?: number;
  /** Endereço de escuta. Padrão `127.0.0.1`. */
  host?: string;
  /** Semente do gerador de dados e das falhas probabilísticas. Padrão 1. */
  semente?: number;
  /** Entregas sintéticas, além das reais das amostras. Padrão 1.800. */
  totalGeradas?: number;
  /** Janela do histórico gerado, em dias. Padrão 14. */
  dias?: number;
  /** Pasta com as respostas reais (`amostras-api`). `null` = não usar amostras. */
  diretorioAmostras?: string | null;
  /** Pasta com o front-end (`bundle`). `null` = não servir o front-end. */
  diretorioBundle?: string | null;
  /**
   * Relógio. Padrão: dados manuais (só andam com `controle.avancar`) e protocolo em tempo real
   * (janela do limite, token e cookie andam sozinhos). Veja `relogio.ts`.
   */
  relogio?: OpcoesRelogio;
  /** Ritmo das entregas novas. Padrão 13 por hora (o do portal real). 0 desliga. */
  entregasPorHora?: number;
  /** Intervalo entre ocorrências de uma entrega, [min, max] ms. Padrão 20 a 22 minutos (o real). */
  intervaloOcorrenciaMs?: [number, number];
  /**
   * `nenhum` (padrão): nenhuma entrega empata em `criado_em` (como nos 10 itens validados no real).
   * `instavel`: o gerador cria grupos de entregas com o MESMO `criado_em` e o MESMO `atualizado_em`,
   * e a ordem dentro de cada grupo varia entre requisições (pseudoaleatória e determinística:
   * semente + contador de consultas). Sem desempate estável, a paginação por offset pode pular itens.
   */
  empates?: "nenhum" | "instavel";
  /**
   * Como `ocorrencia_retroativa` e `ocorrencia_futura` fixam `atualizado_em`:
   * - `i4` (padrão): respeita a I4 (62 de 62 entregas reais): `atualizado_em` = `ocorrido_em` da nova
   *   última ocorrência. A retroativa fica ABAIXO da marca do incremental; a futura fica no futuro;
   * - `agora`: `atualizado_em` = agora (a variante antiga, visível ao incremental; quebra a I4).
   * Cada chamada pode escolher a sua com `variante`.
   */
  mutacaoAtualizadoEm?: "i4" | "agora";
  /** Atraso de visibilidade padrão da mutação `atraso_visibilidade`, em ms. Padrão 30 s. */
  atrasoVisibilidadeMs?: number;
  /** Efeito do estado da conta sobre `/v2` e `/auth/renovar`. Padrão: nenhum. */
  efeitoConta?: Partial<EfeitoConta>;
  /** `true` = o 429 traz `Retry-After` (segundos). Padrão `false`. HIPÓTESE: nunca recebemos um 429 do portal real, então não se sabe se ele manda `Retry-After`. */
  retryAfter?: boolean;
  /**
   * `true` = `atualizado_desde` aceita só os 4 formatos validados (com fuso, sem fuso, UTC com `Z`,
   * só minutos) e o resto dá `400 parametro_invalido`. Padrão `false`: aceita também data simples etc.
   */
  atualizadoDesdeEstrito?: boolean;
  /** `deslizante` (padrão): as 8 h contam da última renovação. `absoluta`: contam do login. */
  expiracaoCookie?: "deslizante" | "absoluta";
  /** Credenciais aceitas no login. Padrão `demo` / `demo123`. */
  credenciais?: { login: string; senha: string };
  conta?: Partial<ConfigConta>;
  /** Validade do token de acesso, em ms. Padrão 3 minutos. */
  tokenTtlMs?: number;
  /** Validade do cookie de renovação, em ms. Padrão 8 horas. */
  cookieTtlMs?: number;
  /** Limite das rotas `/v2`. Padrão 40 por janela de 2 s (o real hoje). */
  limiteRequisicoes?: ConfigLimite;
  /**
   * Janela do limite de `/v2` variável: a cada `mudaACadaMs` sorteia-se uma duração entre `minMs` e
   * `maxMs` (o `janelaMs` de `limiteRequisicoes` deixa de valer). OBSERVADO: o limite ficou em 40 e a
   * janela (`X-RateLimit-Reset`) variou de ~2 s a ~13 s no mesmo dia, mudando de tempos em tempos;
   * HIPÓTESE: o ritmo da mudança e a forma do sorteio (uniforme) são suposição. Padrão: desligada.
   */
  janelaVariavel?: JanelaVariavel;
  /** Limite de tentativas de login. Padrão 10 por 5 minutos. */
  limiteLogin?: ConfigLimite;
  /** Recebe uma linha por requisição atendida. */
  log?: (linha: string) => void;
}

export interface OpcoesResolvidas {
  porta: number;
  host: string;
  semente: number;
  totalGeradas: number;
  dias: number;
  diretorioAmostras: string | null;
  diretorioBundle: string | null;
  relogio: OpcoesRelogio;
  entregasPorHora: number;
  intervaloOcorrenciaMs: [number, number];
  empates: "nenhum" | "instavel";
  mutacaoAtualizadoEm: "i4" | "agora";
  atrasoVisibilidadeMs: number;
  efeitoConta: EfeitoConta;
  retryAfter: boolean;
  atualizadoDesdeEstrito: boolean;
  expiracaoCookie: "deslizante" | "absoluta";
  credenciais: { login: string; senha: string };
  conta: ConfigConta;
  tokenTtlMs: number;
  cookieTtlMs: number;
  limiteRequisicoes: ConfigLimite;
  janelaVariavel: JanelaVariavel | null;
  limiteLogin: ConfigLimite;
  log: ((linha: string) => void) | undefined;
}

export function resolverOpcoes(o: OpcoesPortalFalso): OpcoesResolvidas {
  return {
    porta: o.porta ?? 0,
    host: o.host ?? "127.0.0.1",
    semente: o.semente ?? 1,
    totalGeradas: o.totalGeradas ?? 1800,
    dias: o.dias ?? 14,
    diretorioAmostras: o.diretorioAmostras === undefined ? join(RAIZ_REPOSITORIO, "amostras-api") : o.diretorioAmostras,
    diretorioBundle: o.diretorioBundle === undefined ? join(RAIZ_REPOSITORIO, "bundle") : o.diretorioBundle,
    relogio: o.relogio ?? {},
    entregasPorHora: o.entregasPorHora ?? 13,
    intervaloOcorrenciaMs: o.intervaloOcorrenciaMs ?? [20 * 60_000, 22 * 60_000],
    empates: o.empates ?? "nenhum",
    mutacaoAtualizadoEm: o.mutacaoAtualizadoEm ?? "i4",
    atrasoVisibilidadeMs: o.atrasoVisibilidadeMs ?? 30_000,
    efeitoConta: { v2: "normal", renovar: false, ...o.efeitoConta },
    retryAfter: o.retryAfter ?? false,
    atualizadoDesdeEstrito: o.atualizadoDesdeEstrito ?? false,
    expiracaoCookie: o.expiracaoCookie ?? "deslizante",
    credenciais: o.credenciais ?? { login: "demo", senha: "demo123" },
    conta: {
      nomeEmpresa: "Importadora Freitas Ltda.",
      liberado: true,
      encerrado: false,
      ativada: true,
      fimEm: "2026-12-08T07:00:00-03:00",
      prazoEnvioEm: "2026-12-08T11:00:00-03:00",
      envioLink: "envio-demo",
      perfil: "respondido",
      nomeResponsavel: "Responsável de Demonstração",
      ...o.conta,
    },
    tokenTtlMs: o.tokenTtlMs ?? 180_000,
    cookieTtlMs: o.cookieTtlMs ?? 8 * 3_600_000,
    limiteRequisicoes: o.limiteRequisicoes ?? { max: 40, janelaMs: 2000 },
    janelaVariavel: o.janelaVariavel ? validarJanelaVariavel(o.janelaVariavel) : null,
    limiteLogin: o.limiteLogin ?? { max: 10, janelaMs: 300_000 },
    log: o.log,
  };
}
