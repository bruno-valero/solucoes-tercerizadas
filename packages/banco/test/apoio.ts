/**
 * Apoio aos testes que precisam de Postgres. Leem `DATABASE_URL_TESTE` (um Postgres descartável,
 * ex.: `docker run -d --name rc-coletor-pg -p 127.0.0.1:5546:5432 -e POSTGRES_USER=rotacerta
 * -e POSTGRES_PASSWORD=rotacerta -e POSTGRES_DB=rotacerta postgres:17`) e são pulados sem ela.
 *
 * Isolamento: cada teste ganha um BANCO próprio (`rc_teste_*`), apagado ao fim. Para ser rápido,
 * a migração roda uma vez por processo num banco-modelo, e os demais são cópias dele
 * (`create database ... template`).
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { criarConexao, type Conexao } from "../src/conexao.ts";

export const URL_TESTE = process.env.DATABASE_URL_TESTE;
/** Para `describe(..., { skip: PULAR })`: texto do motivo, ou `false`. */
export const PULAR: string | false = URL_TESTE ? false : "DATABASE_URL_TESTE não definida: testes com Postgres pulados";

const MIGRADOR = fileURLToPath(new URL("../src/migrar.ts", import.meta.url));

export function urlDoBanco(nome: string): string {
  const u = new URL(URL_TESTE as string);
  u.pathname = `/${nome}`;
  return u.toString();
}

/** Roda o migrador de verdade (o mesmo do serviço `migrar`) contra `url`. */
export function rodarMigrador(url: string): Promise<{ codigo: number | null; saida: string }> {
  return new Promise((resolver, rejeitar) => {
    const p = spawn(process.execPath, [MIGRADOR], { env: { ...process.env, DATABASE_URL: url }, stdio: ["ignore", "pipe", "pipe"], timeout: 45_000 });
    let saida = "";
    p.stdout.on("data", (b) => (saida += b));
    p.stderr.on("data", (b) => (saida += b));
    p.on("error", rejeitar);
    p.on("close", (codigo) => resolver({ codigo, saida }));
  });
}

let admin: Conexao | undefined;
function conexaoAdmin(): Conexao {
  admin ??= criarConexao(URL_TESTE, { max: 2, connection: { statement_timeout: 20_000 } });
  return admin;
}

const nomeNovo = () => `rc_teste_${process.pid}_${randomBytes(4).toString("hex")}`;

export interface BancoTeste {
  url: string;
  sql: Conexao;
  apagar(): Promise<void>;
}

async function criarDe(modelo: string | null): Promise<BancoTeste> {
  const nome = nomeNovo();
  const a = conexaoAdmin();
  await a.unsafe(modelo ? `create database ${nome} template ${modelo}` : `create database ${nome}`);
  const url = urlDoBanco(nome);
  const sql = criarConexao(url, { max: 5, connection: { statement_timeout: 10_000 } });
  return {
    url,
    sql,
    async apagar() {
      await sql.end({ timeout: 2 });
      await a.unsafe(`drop database if exists ${nome} with (force)`);
    },
  };
}

/** Banco vazio, sem migração. */
export const criarBancoVazio = () => criarDe(null);

let modelo: Promise<string> | undefined;
/** Banco já migrado (cópia de um modelo migrado uma vez por processo). */
export async function criarBancoMigrado(): Promise<BancoTeste> {
  modelo ??= (async () => {
    const nome = nomeNovo();
    await conexaoAdmin().unsafe(`create database ${nome}`);
    const r = await rodarMigrador(urlDoBanco(nome));
    if (r.codigo !== 0) throw new Error(`migração do modelo falhou:\n${r.saida}`);
    return nome;
  })();
  return criarDe(await modelo);
}

/** Apaga o modelo e fecha a conexão administrativa (chamar no `after` do arquivo). */
export async function encerrarBancos(): Promise<void> {
  if (!admin) return;
  if (modelo) {
    const nome = await modelo.catch(() => null);
    if (nome) await admin.unsafe(`drop database if exists ${nome} with (force)`).catch(() => {});
  }
  await admin.end({ timeout: 2 });
  admin = undefined;
}
