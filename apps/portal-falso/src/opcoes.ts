/** Opções do portal falso e os seus valores padrão. */
import { join } from "node:path";
import type { ConfigLimite } from "./limitador.ts";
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
  /** Relógio. Padrão: manual (o tempo só passa com `controle.avancar`). */
  relogio?: OpcoesRelogio;
  /** Ritmo das entregas novas. Padrão 13 por hora (o do portal real). 0 desliga. */
  entregasPorHora?: number;
  /** Intervalo entre ocorrências de uma entrega, [min, max] ms. Padrão 20 a 22 minutos (o real). */
  intervaloOcorrenciaMs?: [number, number];
  /** Credenciais aceitas no login. Padrão `demo` / `demo123`. */
  credenciais?: { login: string; senha: string };
  conta?: Partial<ConfigConta>;
  /** Validade do token de acesso, em ms. Padrão 3 minutos. */
  tokenTtlMs?: number;
  /** Validade do cookie de renovação, em ms. Padrão 8 horas. */
  cookieTtlMs?: number;
  /** Limite das rotas `/v2`. Padrão 40 por janela de 2 s (o real hoje). */
  limiteRequisicoes?: ConfigLimite;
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
  credenciais: { login: string; senha: string };
  conta: ConfigConta;
  tokenTtlMs: number;
  cookieTtlMs: number;
  limiteRequisicoes: ConfigLimite;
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
    limiteLogin: o.limiteLogin ?? { max: 10, janelaMs: 300_000 },
    log: o.log,
  };
}
