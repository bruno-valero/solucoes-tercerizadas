// Migrador: aplica migracoes/NNNN_*.sql ainda não aplicadas, em ordem,
// cada uma em sua transação, registrando-as em _migracoes.
// Uso: node packages/banco/src/migrar.ts
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { criarConexao } from "./conexao.ts";

const PASTA_MIGRACOES = fileURLToPath(new URL("../migracoes/", import.meta.url));
// Chave arbitrária e fixa do advisory lock, exclusiva do migrador.
const CHAVE_LOCK = 727_001;
const PADRAO_ARQUIVO = /^\d{4}_.+\.sql$/;

const log = (mensagem: string) =>
  console.log(`[migrar] ${new Date().toISOString()} ${mensagem}`);

async function listarArquivos(): Promise<string[]> {
  const nomes = await readdir(PASTA_MIGRACOES);
  return nomes.filter((n) => PADRAO_ARQUIVO.test(n)).sort();
}

async function migrar(): Promise<void> {
  const sql = criarConexao();
  // O lock é por sessão: precisa ficar numa conexão reservada, separada das
  // conexões que as transações das migrações usam.
  const reservada = await sql.reserve();
  try {
    log("aguardando o lock de migração...");
    await reservada`select pg_advisory_lock(${CHAVE_LOCK})`;

    // Criada só depois do lock, para duas execuções simultâneas não colidirem.
    await sql`
      create table if not exists _migracoes (
        nome text primary key,
        aplicada_em timestamptz not null default now()
      )`;

    const aplicadas = new Set(
      (await sql<{ nome: string }[]>`select nome from _migracoes`).map((l) => l.nome),
    );
    const pendentes = (await listarArquivos()).filter((n) => !aplicadas.has(n));

    if (pendentes.length === 0) {
      log(`nada a aplicar (${aplicadas.size} já aplicadas)`);
      return;
    }

    for (const nome of pendentes) {
      const conteudo = await readFile(join(PASTA_MIGRACOES, nome), "utf8");
      await sql.begin(async (tx) => {
        await tx.unsafe(conteudo);
        await tx`insert into _migracoes (nome) values (${nome})`;
      });
      log(`aplicada: ${nome}`);
    }
    log(`concluído: ${pendentes.length} migração(ões) aplicada(s)`);
  } finally {
    await reservada`select pg_advisory_unlock(${CHAVE_LOCK})`.catch(() => {});
    reservada.release();
    await sql.end();
  }
}

try {
  await migrar();
} catch (erro) {
  console.error("[migrar] falhou:", erro);
  process.exit(1);
}
