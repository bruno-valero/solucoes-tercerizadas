/**
 * Guardas de partida, antes de qualquer requisição ao portal:
 * 1. configuração (credenciais preenchidas, `PORTAL_URL` válida), ANTES do lock: um coletor mal
 *    configurado nunca segura o lock do correto;
 * 2. advisory lock próprio do coletor (nunca dois coletores, nunca duas sessões), numa conexão
 *    dedicada, solto ao entrar em `parado`;
 * 3. identidade do portal (URL e login) igual à gravada no banco (nunca misturar a base do
 *    portal real com a do falso, ou de outra conta).
 */
import type { Conexao } from "@rotacerta/banco";
import type { Log } from "./log.ts";
import { dormir } from "./tempo.ts";

/** Chave fixa do advisory lock do coletor (a do migrador é 727_001). */
export const CHAVE_LOCK_COLETOR = 727_002;

/*
 * O lock vive numa CONEXÃO PRÓPRIA (um pool de 1, sem tempo de vida máximo), criada por
 * `FabricaConexaoLock`, e não numa conexão reservada do pool principal (`sql.reserve()`): no
 * postgres.js 3.4, uma conexão reservada cujo backend o banco derrubou lança, na consulta seguinte,
 * um TypeError fora de qualquer promessa, que derrubaria o processo (reproduzido nos testes). Um
 * pool de 1 reconecta sozinho: a sessão nova não tem o lock, `verificar` devolve false e o coletor
 * o readquire. As consultas vão sem parâmetros (a chave é uma constante numérica).
 */
const SQL_TENTAR = `select pg_try_advisory_lock(${CHAVE_LOCK_COLETOR}) as ok`;
const SQL_SOLTAR = `select pg_advisory_unlock(${CHAVE_LOCK_COLETOR})`;
const SQL_VERIFICAR = `
  select exists (
    select 1 from pg_locks
    where locktype = 'advisory' and classid = 0 and objid = ${CHAVE_LOCK_COLETOR} and objsubid = 1
      and pid = pg_backend_pid() and granted
  ) as ok`;

/** Cria a conexão dedicada do lock (ex.: `criarConexao(url, OPCOES_CONEXAO_LOCK)`). */
export type FabricaConexaoLock = () => Conexao;

/** Uma conexão só, que nunca é reciclada (reciclar soltaria o lock). */
export const OPCOES_CONEXAO_LOCK = { max: 1, max_lifetime: null, idle_timeout: 0 } as const;

export interface LockColetor {
  /** O lock ainda é nosso? (A conexão pode ter caído junto com o banco.) */
  verificar(): Promise<boolean>;
  liberar(): Promise<void>;
}

/**
 * Espera até obter o lock, tentando a cada `intervaloMs`. Enquanto outro coletor o segura, só
 * registra no log: nenhuma requisição ao portal. Devolve `null` se `sinal` abortar antes.
 */
export async function adquirirLock(
  fabrica: FabricaConexaoLock,
  log: Log,
  { intervaloMs = 5_000, sinal }: { intervaloMs?: number; sinal?: AbortSignal } = {},
): Promise<LockColetor | null> {
  let avisadoEm = 0;
  const conexao = fabrica();
  while (!sinal?.aborted) {
    try {
      const [l] = await conexao.unsafe<{ ok: boolean }[]>(SQL_TENTAR);
      if (l?.ok) {
        if (avisadoEm) log("guarda", "lock obtido: este é o único coletor ativo");
        return criarHandle(conexao);
      }
      if (Date.now() - avisadoEm > 60_000) {
        log("guarda", `outro coletor já está ativo (advisory lock ${CHAVE_LOCK_COLETOR}): aguardando, sem tocar no portal`);
        avisadoEm = Date.now();
      }
    } catch (e) {
      log("banco", `não consegui tentar o lock: ${(e as Error).message}`);
    }
    await dormir(intervaloMs, sinal);
  }
  await conexao.end({ timeout: 2 }).catch(() => {});
  return null;
}

/** Uma tentativa só, sem esperar: o lock se estiver livre, senão `null`. */
export async function tentarLock(fabrica: FabricaConexaoLock): Promise<LockColetor | null> {
  const conexao = fabrica();
  try {
    const [l] = await conexao.unsafe<{ ok: boolean }[]>(SQL_TENTAR);
    if (l?.ok) return criarHandle(conexao);
  } catch {
    /* banco fora: trata como ocupado */
  }
  await conexao.end({ timeout: 2 }).catch(() => {});
  return null;
}

function criarHandle(conexao: Conexao): LockColetor {
  let liberado = false;
  return {
    async verificar() {
      if (liberado) return false;
      try {
        const [l] = await conexao.unsafe<{ ok: boolean }[]>(SQL_VERIFICAR);
        return l?.ok === true;
      } catch {
        return false;
      }
    },
    async liberar() {
      if (liberado) return;
      liberado = true;
      await conexao.unsafe(SQL_SOLTAR).catch(() => {}); // conexão caída: o lock já se foi com ela
      await conexao.end({ timeout: 2 }).catch(() => {});
    },
  };
}

export type ResultadoIdentidade = { ok: true; primeira: boolean } | { ok: false; motivo: string };

/**
 * Compara a identidade configurada com a gravada. `registrar = true` grava se ainda não houver
 * (numa única instrução: compara e grava de forma atômica). O coletor confere sem gravar na
 * partida e só grava depois do primeiro login bem-sucedido, para que um login digitado errado
 * na primeira execução não "prenda" a base a uma identidade que nunca funcionou.
 * O login não aparece na mensagem (é dado da conta).
 */
export async function conferirIdentidade(sql: Conexao, url: string, login: string, registrar: boolean): Promise<ResultadoIdentidade> {
  const [l] = registrar
    ? await sql<{ url_antes: string | null; login_antes: string | null; portal_url: string; portal_login: string }[]>`
        update estado_coletor e set
          portal_url = coalesce(a.portal_url, ${url}),
          portal_login = coalesce(a.portal_login, ${login}),
          atualizado_em = now()
        from (select portal_url, portal_login from estado_coletor where id = 1 for update) a
        where e.id = 1
        returning a.portal_url as url_antes, a.portal_login as login_antes, e.portal_url, e.portal_login`
    : await sql<{ url_antes: string | null; login_antes: string | null; portal_url: string | null; portal_login: string | null }[]>`
        select portal_url as url_antes, portal_login as login_antes, portal_url, portal_login from estado_coletor where id = 1`;
  if (!l) throw new Error("estado_coletor sem a linha 1: a migração foi aplicada?");
  const divergencias: string[] = [];
  if (l.portal_url !== null && l.portal_url !== url) divergencias.push(`URL gravada ${l.portal_url}, configurada ${url}`);
  if (l.portal_login !== null && l.portal_login !== login) divergencias.push("login diferente do configurado");
  if (divergencias.length > 0) {
    return {
      ok: false,
      motivo:
        `esta base pertence a outro portal ou conta (${divergencias.join("; ")}). ` +
        `Recuso misturar as bases: aponte para o portal certo ou zere a base (make zerar)`,
    };
  }
  return { ok: true, primeira: registrar && l.url_antes === null };
}
