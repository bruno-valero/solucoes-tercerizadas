// Migrador: aplica migracoes/NNNN_*.sql ainda não aplicadas, em ordem,
// cada uma em sua transação, registrando-as em _migracoes com o checksum do conteúdo.
// Uma migração já aplicada que tenha sido editada ou apagada depois faz o migrador falhar.
// Uso: node packages/banco/src/migrar.ts
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { aguardarBanco, criarConexao } from "./conexao.ts";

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

const checksum = (conteudo: string) => createHash("sha256").update(conteudo).digest("hex");

async function migrar(): Promise<void> {
  const sql = criarConexao();
  // No primeiro boot com volume vazio o Postgres pode recusar conexões por alguns segundos.
  await aguardarBanco(sql, { log });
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
        checksum text,
        aplicada_em timestamptz not null default now()
      )`;

    const arquivos = await listarArquivos();
    const conteudos = new Map<string, string>();
    for (const nome of arquivos) {
      conteudos.set(nome, await readFile(join(PASTA_MIGRACOES, nome), "utf8"));
    }

    const aplicadas = await sql<{ nome: string; checksum: string | null }[]>`
      select nome, checksum from _migracoes`;
    for (const { nome, checksum: gravado } of aplicadas) {
      const conteudo = conteudos.get(nome);
      if (conteudo === undefined) {
        throw new Error(
          `a migração ${nome} está aplicada na base mas o arquivo não existe mais; ` +
            `restaure o arquivo ou zere a base (make zerar) se ainda estiver em desenvolvimento`,
        );
      }
      if (gravado !== null && gravado !== checksum(conteudo)) {
        throw new Error(
          `a migração ${nome} foi alterada depois de aplicada; crie uma nova migração ` +
            `ou zere a base (make zerar) se ainda estiver em desenvolvimento`,
        );
      }
    }

    const nomesAplicados = new Set(aplicadas.map((l) => l.nome));
    const pendentes = arquivos.filter((n) => !nomesAplicados.has(n));

    if (pendentes.length === 0) {
      log(`nada a aplicar (${nomesAplicados.size} já aplicadas)`);
      return;
    }

    for (const nome of pendentes) {
      const conteudo = conteudos.get(nome)!;
      await sql.begin(async (tx) => {
        await tx.unsafe(conteudo);
        await tx`insert into _migracoes (nome, checksum) values (${nome}, ${checksum(conteudo)})`;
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
