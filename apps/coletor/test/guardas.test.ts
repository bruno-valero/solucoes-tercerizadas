/**
 * Guardas de partida: nada toca o portal com credenciais vazias, com a base de outro portal ou
 * enquanto outro coletor segura o lock. A identidade é gravada no primeiro acesso bem-sucedido.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { credencialVazia, lerConfig, normalizarUrl } from "../src/config.ts";
import { CHAVE_LOCK_COLETOR, tentarLock } from "../src/guardas.ts";
import { configDe, criarAmbiente, fabricaLock, esperarAte, esperarModo, modoAtual, PULAR, rodarColetor } from "./apoio.ts";

describe("configuração", () => {
  it("credencial vazia: '' ou só espaços (mesma normalização para checar e enviar)", () => {
    // Só trim: o Compose e o `node --env-file` já tiram as aspas do .env; o valor enviado é o mesmo.
    for (const v of [undefined, "", "   ", "\t\n"]) assert.equal(credencialVazia(v), true, JSON.stringify(v));
    for (const v of ["demo", " demo ", "'a'", "0"]) assert.equal(credencialVazia(v), false, v);
    assert.equal(lerConfig({ RC_LOGIN: " demo ", RC_SENHA: " s3nha " }).senha, "s3nha");
  });

  it("RECONCILIACAO_INTERVALO_S: padrão 900 s; vazio, 0 ou inválido → padrão; repouso dobra", () => {
    assert.equal(lerConfig({}).reconciliacaoIntervaloMs, 900_000);
    assert.equal(lerConfig({ RECONCILIACAO_INTERVALO_S: "" }).reconciliacaoIntervaloMs, 900_000);
    assert.equal(lerConfig({ RECONCILIACAO_INTERVALO_S: "0" }).reconciliacaoIntervaloMs, 900_000);
    assert.equal(lerConfig({ RECONCILIACAO_INTERVALO_S: "abc" }).reconciliacaoIntervaloMs, 900_000);
    assert.equal(lerConfig({ RECONCILIACAO_INTERVALO_S: "60" }).reconciliacaoIntervaloMs, 60_000);
    assert.equal(lerConfig({ MODO_COLETOR: "repouso" }).reconciliacaoIntervaloMs, 1_800_000);
    assert.equal(lerConfig({ MODO_COLETOR: "repouso", RECONCILIACAO_INTERVALO_S: "60" }).reconciliacaoIntervaloMs, 120_000);
  });

  it("URL normalizada; inválida vira null", () => {
    assert.equal(normalizarUrl("https://Exemplo.com.br/"), "https://exemplo.com.br");
    assert.equal(normalizarUrl("http://127.0.0.1:4011"), "http://127.0.0.1:4011");
    assert.equal(normalizarUrl("ftp://x"), null);
    assert.equal(normalizarUrl("não é url"), null);
    assert.equal(lerConfig({ RC_LOGIN: "demo", RC_SENHA: "  " }).credenciaisPreenchidas, false);
  });
});

describe("guardas de partida", { skip: PULAR }, () => {
  for (const [nome, extra] of [
    ["senha só com espaços", { senha: "   ", credenciaisPreenchidas: false }],
    ["PORTAL_URL ausente", { portalUrl: null }],
  ] as const) {
    it(`${nome} → parado, sem nenhuma requisição, processo vivo`, async () => {
      const amb = await criarAmbiente();
      const c = rodarColetor(amb, { config: configDe(amb.portal, extra) });
      try {
        await esperarModo(amb, "parado");
        assert.match((await modoAtual(amb)).motivo_modo ?? "", /nenhuma requisição foi feita/);
        await new Promise((r) => setTimeout(r, 600));
        assert.equal(amb.requisicoes(), 0);
      } finally {
        await c.parar();
        await amb.fechar();
      }
    });
  }

  it("base de outro portal → parado, sem nenhuma requisição", async () => {
    const amb = await criarAmbiente();
    await amb.banco.sql`update estado_coletor set portal_url = 'https://rotacerta.exemplo', portal_login = 'demo'`;
    const c = rodarColetor(amb);
    try {
      await esperarModo(amb, "parado");
      const { motivo_modo } = await modoAtual(amb);
      assert.match(motivo_modo ?? "", /outro portal ou conta .*URL gravada https:\/\/rotacerta\.exemplo/);
      await new Promise((r) => setTimeout(r, 600));
      assert.equal(amb.requisicoes(), 0);
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });

  it("base de outro login → parado, e o login não aparece na mensagem", async () => {
    const amb = await criarAmbiente();
    await amb.banco.sql`update estado_coletor set portal_login = 'fulano'`;
    const c = rodarColetor(amb);
    try {
      await esperarModo(amb, "parado");
      const { motivo_modo } = await modoAtual(amb);
      assert.match(motivo_modo ?? "", /login diferente do configurado/);
      assert.doesNotMatch(motivo_modo ?? "", /fulano/);
      assert.equal(amb.requisicoes(), 0);
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });

  it("primeira execução grava a identidade depois do primeiro acesso; a segunda confere e segue", async () => {
    const amb = await criarAmbiente();
    try {
      const c = rodarColetor(amb);
      await esperarModo(amb, "operando");
      await c.parar();
      const [l] = await amb.banco.sql<{ portal_url: string; portal_login: string }[]>`select portal_url, portal_login from estado_coletor`;
      assert.deepEqual({ ...l }, { portal_url: amb.portal.url, portal_login: "demo" });
      assert.ok(amb.log.linhas.some((x) => /identidade do portal gravada/.test(x)));

      const logins = amb.requisicoes("login");
      await amb.banco.sql`update estado_coletor set modo = 'iniciando'`;
      const d = rodarColetor(amb);
      await esperarModo(amb, "operando");
      await d.parar();
      assert.equal(amb.requisicoes("login"), logins, "reinício reaproveitou a sessão");
    } finally {
      await amb.fechar();
    }
  });

  it("senha recusada pelo portal → parado (sem insistir no login)", async () => {
    const amb = await criarAmbiente();
    const c = rodarColetor(amb, { config: configDe(amb.portal, { senha: "errada" }) });
    try {
      await esperarModo(amb, "parado");
      assert.match((await modoAtual(amb)).motivo_modo ?? "", /credenciais_invalidas/);
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(amb.requisicoes("login"), 1);
      const [l] = await amb.banco.sql<{ portal_url: string | null }[]>`select portal_url from estado_coletor`;
      assert.equal(l!.portal_url, null, "identidade não gravada sem um acesso bem-sucedido");
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });

  it("segundo coletor: espera o lock sem tocar no portal; assume quando o primeiro sai", async () => {
    const amb = await criarAmbiente();
    const outro = await amb.banco.sql.reserve();
    await outro`select pg_advisory_lock(${CHAVE_LOCK_COLETOR})`;
    const c = rodarColetor(amb);
    try {
      await esperarAte(() => amb.log.linhas.some((l) => /outro coletor já está ativo/.test(l)), 5_000, "aviso do lock");
      await new Promise((r) => setTimeout(r, 600));
      assert.equal(amb.requisicoes(), 0, "nenhuma requisição enquanto outro coletor segura o lock");
      await outro`select pg_advisory_unlock(${CHAVE_LOCK_COLETOR})`;
      await esperarModo(amb, "operando");
      assert.ok(amb.log.linhas.some((l) => /lock obtido/.test(l)));
    } finally {
      outro.release();
      await c.parar();
      await amb.fechar();
    }
  });

  it("dois coletores ao mesmo tempo: só um fala com o portal", async () => {
    const amb = await criarAmbiente();
    const a = rodarColetor(amb);
    try {
      await esperarModo(amb, "operando");
      const b = rodarColetor(amb);
      await esperarAte(() => amb.log.linhas.filter((l) => /outro coletor já está ativo/.test(l)).length >= 1, 5_000, "segundo esperando");
      assert.equal(amb.requisicoes("login"), 1);
      await b.parar();
    } finally {
      await a.parar();
      await amb.fechar();
    }
  });

  it("parado por configuração não segura o lock: um coletor correto roda ao mesmo tempo", async () => {
    const amb = await criarAmbiente();
    const errado = rodarColetor(amb, { config: configDe(amb.portal, { portalUrl: null }) });
    try {
      await esperarModo(amb, "parado");
      const certo = rodarColetor(amb);
      await esperarModo(amb, "operando");
      await certo.parar();
    } finally {
      await errado.parar();
      await amb.fechar();
    }
  });

  it("parado por configuração com outro coletor ativo: não apaga o modo dele no banco", async () => {
    const amb = await criarAmbiente();
    const certo = rodarColetor(amb);
    try {
      await esperarModo(amb, "operando");
      const errado = rodarColetor(amb, { config: configDe(amb.portal, { senha: "", credenciaisPreenchidas: false }) });
      await esperarAte(() => amb.log.linhas.some((l) => /outro coletor está ativo; o modo dele no banco não foi alterado/.test(l)), 5_000, "aviso");
      assert.equal((await modoAtual(amb)).modo, "operando");
      await errado.parar();
    } finally {
      await certo.parar();
      await amb.fechar();
    }
  });

  for (const [nome, preparar, extra] of [
    ["identidade de outro portal", (amb: Awaited<ReturnType<typeof criarAmbiente>>) => amb.banco.sql`update estado_coletor set portal_url = 'https://outro.exemplo'`, {}],
    ["senha recusada", async () => {}, { senha: "errada" }],
  ] as const) {
    it(`parado (${nome}) solta o advisory lock`, async () => {
      const amb = await criarAmbiente();
      await preparar(amb);
      const c = rodarColetor(amb, { config: configDe(amb.portal, extra) });
      try {
        await esperarModo(amb, "parado");
        await esperarAte(() => amb.log.linhas.some((l) => /lock liberado/.test(l)), 5_000, "lock liberado");
        const l = await tentarLock(fabricaLock(amb));
        assert.ok(l, "o lock está livre");
        await l.liberar();
      } finally {
        await c.parar();
        await amb.fechar();
      }
    });
  }

  it("lock perdido (conexão derrubada): readquire e regrava o cookie que só estava na memória", async () => {
    const amb = await criarAmbiente({ tokenTtlMs: 1_500 });
    const c = rodarColetor(amb);
    const sql = amb.banco.sql;
    try {
      await esperarModo(amb, "operando");
      // O banco passa a recusar gravações na sessão: a próxima renovação troca o cookie só na memória.
      await sql.unsafe(`
        create function falha_sessao() returns trigger language plpgsql as $$ begin raise exception 'falha simulada'; end $$;
        create trigger falha_sessao before update on sessao_portal for each row execute function falha_sessao();`);
      await esperarAte(() => amb.log.linhas.some((l) => /não consegui gravar o cookie novo/.test(l)), 10_000, "gravação falhou");
      // O log acima já prova a renovação com a gravação recusada. Comparar com uma contagem tirada
      // depois do gatilho era corrida: a renovação podia ter chegado ao portal antes e falhado ao
      // gravar depois (intermitente sob carga).
      assert.ok(amb.requisicoes("renovar") >= 1);
      // A conexão do lock cai (como numa queda do banco) e o banco volta a aceitar gravações.
      await sql.unsafe(`drop trigger falha_sessao on sessao_portal`);
      // pg_locks é do cluster inteiro: filtra o banco deste teste (outros arquivos rodam em paralelo).
      await sql`select pg_terminate_backend(l.pid) from pg_locks l
        where l.locktype = 'advisory' and l.objid = ${CHAVE_LOCK_COLETOR} and l.granted
          and l.database = (select oid from pg_database where datname = current_database())`;
      await esperarAte(() => amb.log.linhas.some((l) => /a sessão em memória era mais nova que a do banco e foi regravada/.test(l)), 10_000, "conciliação");
      assert.ok(amb.log.linhas.some((l) => /lock readquirido/.test(l)));
      await c.parar();

      // O cookie regravado vale: um "reinício" renova com ele, sem login.
      const logins = amb.requisicoes("login");
      await sql`update sessao_portal set expira_em = now() - interval '1 minute'`;
      const p = amb.montar();
      await p.sessao.carregar();
      await p.portal.estadoConta();
      assert.equal(amb.requisicoes("login"), logins, "nenhum login: o cookie do banco era o vigente");
    } finally {
      await c.parar();
      await amb.fechar();
    }
  });

  it("ponto de entrada: retoma após a perda de uma transação e da conexão do lock", async () => {
    const amb = await criarAmbiente();
    const sql = amb.banco.sql;
    let log = "";
    const iniciar = () => {
      const processo = spawn(process.execPath, [fileURLToPath(new URL("../src/principal.ts", import.meta.url))], {
        env: { ...process.env, DATABASE_URL: amb.banco.url, PORTAL_URL: amb.portal.url, RC_LOGIN: "demo", RC_SENHA: "demo123" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      processo.stdout.on("data", (b) => (log += b));
      processo.stderr.on("data", (b) => (log += b));
      return { processo, fechado: once(processo, "close") };
    };
    let atual: ReturnType<typeof iniciar> | undefined;
    try {
      await sql.unsafe(`create function pausar_entrega() returns trigger language plpgsql as $$
        begin perform pg_sleep(30); return new; end $$;
        create trigger pausar_entrega before insert on entregas for each row execute function pausar_entrega()`);
      atual = iniciar();
      let pid: number | undefined;
      await esperarAte(async () => {
        const [linha] = await sql<{ pid: number }[]>`select pid from pg_stat_activity
          where datname = current_database() and wait_event = 'PgSleep'`;
        pid = linha?.pid;
        return pid !== undefined;
      }, 10_000, "transação da carga suspensa");
      await sql`select pg_terminate_backend(${pid!})`;
      await sql`drop trigger pausar_entrega on entregas`;
      await esperarAte(async () => atual!.processo.exitCode !== null || (await modoAtual(amb)).modo === "operando",
        15_000, "retomada ou saída para o supervisor reiniciar");
      if (atual.processo.exitCode !== null) {
        assert.equal(atual.processo.exitCode, 1, log);
        await atual.fechado;
        atual = iniciar();
        await esperarModo(amb, "operando");
      }

      await sql`select pg_terminate_backend(l.pid) from pg_locks l
        where l.locktype = 'advisory' and l.objid = ${CHAVE_LOCK_COLETOR} and l.granted
          and l.database = (select oid from pg_database where datname = current_database())`;
      await esperarAte(() => log.includes("lock readquirido"), 10_000, "lock readquirido pelo ponto de entrada");
      assert.equal(atual.processo.exitCode, null, log);
      assert.equal(amb.requisicoes("login"), 1, "retomada reaproveitou a sessão");
    } finally {
      try {
        if (atual && atual.processo.exitCode === null) {
          const limite = setTimeout(() => atual!.processo.kill("SIGKILL"), 5_000);
          try {
            atual.processo.kill("SIGTERM");
            await atual.fechado;
          } finally {
            clearTimeout(limite);
          }
        }
      } finally {
        await amb.fechar();
      }
    }
  });
});
