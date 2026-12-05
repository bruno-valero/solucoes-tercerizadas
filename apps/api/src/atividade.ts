/**
 * Sinal de atividade da interface. Cada requisição às rotas de leitura da interface
 * (`/api/entregas*`, `/api/status`, `/api/painel`, `/api/sincronizacao`) marca `atividade_interface.ativa_em`;
 * o coletor lê esse instante para acelerar o incremental enquanto alguém olha a tela.
 *
 * - No máximo uma escrita a cada 5 s: a própria condição do UPDATE decide (não escreve se
 *   `ativa_em` é recente), então vários processos da API também respeitam o limite.
 * - Não bloqueia a resposta: é disparado sem `await`; uma falha só é registrada no log.
 * - `/api/saude` não conta (é sondagem de infraestrutura, não alguém olhando a tela).
 */
import type { Conexao } from "@rotacerta/banco";

/** Rotas cuja consulta indica que a interface está aberta. */
const ROTAS_DE_ATIVIDADE = /^\/api\/(entregas|status|painel|sincronizacao)(\/|$)/;

/** O caminho (sem query string) conta como atividade da interface? */
export function contaComoAtividade(url: string): boolean {
  const caminho = url.split("?")[0] ?? "";
  return ROTAS_DE_ATIVIDADE.test(caminho);
}

/** Marca a atividade. Nunca lança: erro vira uma linha de log. */
export function registrarAtividade(sql: Conexao, log: (mensagem: string, erro: unknown) => void): void {
  void Promise.resolve()
    .then(
      () => sql`update atividade_interface set ativa_em = now()
        where id = 1 and (ativa_em is null or ativa_em < now() - interval '5 seconds')`,
    )
    .catch((erro: unknown) => log("não foi possível marcar a atividade da interface", erro));
}
