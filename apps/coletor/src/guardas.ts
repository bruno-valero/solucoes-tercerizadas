/**
 * Guardas de partida, antes de qualquer requisição ao portal:
 * 1. advisory lock próprio do coletor (nunca dois coletores, nunca duas sessões);
 * 2. credenciais preenchidas (vazias → `parado`, sem gastar o limite de login);
 * 3. identidade do portal (URL e login) igual à gravada no banco (nunca misturar a base do
 *    portal real com a do falso, ou de outra conta).
 */
import type { Conexao } from "@rotacerta/banco";
import type { Log } from "./log.ts";
import { dormir } from "./tempo.ts";

/** Chave fixa do advisory lock do coletor (a do migrador é 727_001). */
export const CHAVE_LOCK_COLETOR = 727_002;

export interface LockColetor {
  /** O lock ainda é nosso? (A conexão reservada pode ter caído junto com o banco.) */
  verificar(): Promise<boolean>;
  liberar(): Promise<void>;
}

/**
 * Espera até obter o lock, tentando a cada `intervaloMs`. Enquanto outro coletor o segura, só
 * registra no log: nenhuma requisição ao portal. Devolve `null` se `sinal` abortar antes.
 * O lock é de sessão do Postgres, então fica numa conexão reservada, viva enquanto o processo vive.
 */
export async function adquirirLock(
  sql: Conexao,
  log: Log,
  { intervaloMs = 5_000, sinal }: { intervaloMs?: number; sinal?: AbortSignal } = {},
): Promise<LockColetor | null> {
  let avisadoEm = 0;
  while (!sinal?.aborted) {
    let reservada: Awaited<ReturnType<Conexao["reserve"]>> | undefined;
    try {
      reservada = await sql.reserve();
      const [l] = await reservada<{ ok: boolean }[]>`select pg_try_advisory_lock(${CHAVE_LOCK_COLETOR}) as ok`;
      if (l?.ok) {
        if (avisadoEm) log("guarda", "lock obtido: este é o único coletor ativo");
        return criarHandle(reservada);
      }
      reservada.release();
      if (Date.now() - avisadoEm > 60_000) {
        log("guarda", `outro coletor já está ativo (advisory lock ${CHAVE_LOCK_COLETOR}): aguardando, sem tocar no portal`);
        avisadoEm = Date.now();
      }
    } catch (e) {
      reservada?.release();
      log("banco", `não consegui tentar o lock: ${(e as Error).message}`);
    }
    await dormir(intervaloMs, sinal);
  }
  return null;
}

function criarHandle(reservada: Awaited<ReturnType<Conexao["reserve"]>>): LockColetor {
  let liberado = false;
  return {
    async verificar() {
      if (liberado) return false;
      try {
        const [l] = await reservada<{ ok: boolean }[]>`
          select exists (
            select 1 from pg_locks
            where locktype = 'advisory' and classid = 0 and objid = ${CHAVE_LOCK_COLETOR} and objsubid = 1
              and pid = pg_backend_pid() and granted
          ) as ok`;
        return l?.ok === true;
      } catch {
        return false;
      }
    },
    async liberar() {
      if (liberado) return;
      liberado = true;
      try {
        await reservada`select pg_advisory_unlock(${CHAVE_LOCK_COLETOR})`;
      } catch {
        /* conexão caída: o lock já se foi com ela */
      }
      reservada.release();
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
