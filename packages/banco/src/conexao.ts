import postgres from "postgres";

export type Conexao = postgres.Sql;

/** OIDs dos tipos `date` e `bigint` (int8) no Postgres. */
const OID_DATE = 1082;
const OID_INT8 = 20;

/** Cria a conexão com o Postgres a partir de DATABASE_URL (ou da URL passada). */
export function criarConexao(
  url: string | undefined = process.env.DATABASE_URL,
  opcoes: postgres.Options<{}> = {},
): Conexao {
  if (!url) {
    throw new Error("DATABASE_URL não definida");
  }
  return postgres(url, {
    // Sem ruído de NOTICE (ex.: "relation already exists, skipping") nos logs.
    onnotice: () => {},
    types: {
      // `date` sai como texto "AAAA-MM-DD". O padrão do postgres.js vira um Date à
      // meia-noite UTC, que em −03:00 aparece como o dia anterior (previsao_entrega).
      data: {
        to: OID_DATE,
        from: [OID_DATE],
        serialize: (valor: string) => valor,
        parse: (valor: string) => valor,
      },
      // `bigint` (e count(*)) sai como number, não como texto. Seguro aqui: os nossos bigint
      // (ids de varredura e de alerta, versões da fila) ficam muito abaixo de 2^53.
      inteiro64: {
        to: OID_INT8,
        from: [OID_INT8],
        serialize: (valor: number) => String(valor),
        parse: (valor: string) => {
          const n = Number(valor);
          if (!Number.isSafeInteger(n)) throw new Error(`bigint fora da faixa segura: ${valor}`);
          return n;
        },
      },
    },
    ...opcoes,
  });
}

/**
 * Espera o banco aceitar conexões, com novas tentativas. No primeiro boot com volume vazio,
 * o Postgres reinicia depois do initdb; uma conexão nesse intervalo é recusada.
 */
export async function aguardarBanco(
  sql: Conexao,
  { tentativas = 30, intervaloMs = 1000, log = (_: string) => {} } = {},
): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await sql`select 1`;
      return;
    } catch (erro) {
      if (i >= tentativas) throw erro;
      log(`banco ainda indisponível (tentativa ${i}/${tentativas}): ${(erro as Error).message}`);
      await new Promise((r) => setTimeout(r, intervaloMs));
    }
  }
}
