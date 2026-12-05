import postgres from "postgres";

export type Conexao = postgres.Sql;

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
    ...opcoes,
  });
}
