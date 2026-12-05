/** Estado compartilhado entre o servidor HTTP e o `controle`. */
import type { Falhas } from "./falhas.ts";
import type { Limitador } from "./limitador.ts";
import type { ConfigConta, OpcoesResolvidas } from "./opcoes.ts";
import type { Relogio } from "./relogio.ts";
import type { Sessoes } from "./sessoes.ts";
import type { Simulacao } from "./simulacao.ts";

export interface Contexto {
  opcoes: OpcoesResolvidas;
  relogio: Relogio;
  sim: Simulacao;
  falhas: Falhas;
  sessoes: Sessoes;
  limiteApi: Limitador;
  limiteLogin: Limitador;
  /** Estado da conta, alterável em tempo de execução. */
  conta: ConfigConta;
  /** Requisições atendidas por rota (`login`, `lista`, ..., `desconhecida`). */
  contadores: Record<string, number>;
  /** Leva a simulação até o instante atual do relógio dos dados. */
  sincronizar(): void;
}
