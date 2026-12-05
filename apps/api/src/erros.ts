/** Erros e validação de resposta compartilhados pelas rotas. */

/** Erro com status HTTP e código curto, devolvido como `{ erro, mensagem }`. */
export class ErroHttp extends Error {
  status: number;
  codigo: string;
  constructor(status: number, codigo: string, mensagem: string) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

/**
 * Valida a resposta com o schema compartilhado (`@rotacerta/contratos`) antes de enviar: um desvio
 * entre o que a API monta e o contrato vira erro 500 visível nos testes, não um dado torto na tela.
 */
export function validar<T>(schema: { parse(dado: unknown): T }, corpo: unknown): T {
  return schema.parse(corpo);
}
