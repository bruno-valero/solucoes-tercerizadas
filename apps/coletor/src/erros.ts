/**
 * Erros que o coletor distingue. Cada um leva a uma reação diferente no laço principal
 * (`coletor.ts`): nenhum deles encerra o processo.
 */
import type { RotaSaude } from "./telemetria.ts";

/** Como uma requisição falhou depois das retentativas. */
export type TipoFalha =
  | "rede" //          conexão recusada, derrubada ou corpo interrompido
  | "timeout" //       sem resposta dentro do prazo
  | "http_5xx" //      500, 502, 504... (503 em HTML é "manutencao")
  | "manutencao" //    503 em HTML: página de manutenção, sem JSON
  | "json_invalido" // 2xx com corpo que não é JSON (truncado)
  | "envelope" //      JSON válido fora do contrato (Zod)
  | "limite" //        429 seguidos demais
  | "sessao" //        401 mesmo depois de renovar
  | "sem_resposta" //  login sem resposta da aplicação (rede, timeout, 5xx, HTML): não conta no orçamento
  | "mudanca" //       sinal estrutural de mudança técnica (rota inexistente, cliente não suportado)
  | "http"; //         outro status inesperado

/** Falha do portal (transitória ou de contrato): o laço espera com backoff e tenta de novo. */
export class ErroPortal extends Error {
  readonly rota: RotaSaude;
  readonly tipo: TipoFalha;
  readonly status: number | undefined;
  constructor(rota: RotaSaude, tipo: TipoFalha, mensagem: string, status?: number) {
    super(truncar(mensagem));
    this.name = "ErroPortal";
    this.rota = rota;
    this.tipo = tipo;
    this.status = status;
  }
}

/** A conta não permite trabalhar agora (encerrada, não liberada, não ativada): modo de espera. */
export class ErroConta extends Error {
  readonly codigo: string;
  constructor(codigo: string, mensagem: string) {
    super(mensagem);
    this.name = "ErroConta";
    this.codigo = codigo;
  }
}

/** Login proibido até `ate` (limite_excedido, orçamento esgotado, conta recusada): espera sem requisição. */
export class ErroLoginBloqueado extends Error {
  readonly ate: Date;
  readonly causa: string;
  constructor(ate: Date, causa: string) {
    super(`login adiado até ${ate.toISOString()} (${causa})`);
    this.name = "ErroLoginBloqueado";
    this.ate = ate;
    this.causa = causa;
  }
}

/** O portal recusou login e senha: só uma correção humana resolve (modo parado). */
export class ErroCredenciais extends Error {
  constructor() {
    super("o portal recusou login e senha (credenciais_invalidas)");
    this.name = "ErroCredenciais";
  }
}

/** Teto de qualquer texto vindo do portal antes de ir para o log ou o banco. */
export const MAX_TEXTO_PORTAL = 300;

/** Corta textos longos (corpos de erro, códigos, mensagens) para o log e o banco. */
export function truncar(texto: string, max = MAX_TEXTO_PORTAL): string {
  return texto.length <= max ? texto : `${texto.slice(0, max)}…`;
}

/** Código `erro` do corpo JSON de uma resposta de erro, se houver (truncado). */
export function codigoErro(corpo: unknown): string | undefined {
  if (typeof corpo === "object" && corpo !== null && typeof (corpo as { erro?: unknown }).erro === "string") {
    return truncar((corpo as { erro: string }).erro, 100);
  }
  return undefined;
}

/** O processo está encerrando: nenhuma requisição nova; o laço só termina. */
export class ErroEncerrando extends Error {
  constructor() {
    super("encerrando");
    this.name = "ErroEncerrando";
  }
}

export class ErroLockPerdido extends Error {
  constructor() {
    super("lock do coletor perdido durante o trabalho");
    this.name = "ErroLockPerdido";
  }
}

/** A base pertence a outro portal ou conta: modo parado. */
export class ErroIdentidade extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = "ErroIdentidade";
  }
}
