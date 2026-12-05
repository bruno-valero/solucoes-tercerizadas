/** O ponto de entrada (`principal.ts`): HOST padrão só local, senha fora do log e variáveis de ambiente novas. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CLIENTE_PORTAL } from "@rotacerta/contratos";

const PRINCIPAL = join(import.meta.dirname, "../src/principal.ts");

/** Sobe `principal.ts` com `PORTA=0` e devolve a primeira linha do log e a porta; `parar` encerra o processo. */
async function iniciar(env: Record<string, string>) {
  const ambiente: Record<string, string> = { PATH: process.env.PATH ?? "", PORTA: "0", TOTAL_GERADAS: "10", SILENCIOSO: "1", ...env };
  const filho = spawn(process.execPath, [PRINCIPAL], { env: ambiente, stdio: ["ignore", "pipe", "pipe"] });
  let saida = "";
  let erros = "";
  filho.stderr.on("data", (b: Buffer) => (erros += b.toString()));
  const linha = await new Promise<string>((ok, falha) => {
    filho.stdout.on("data", (b: Buffer) => {
      saida += b.toString();
      if (saida.includes("\n")) ok(saida);
    });
    filho.on("exit", (codigo) => falha(new Error(`principal.ts saiu (${codigo}): ${erros}`)));
  });
  const porta = Number(/porta (\d+)/.exec(linha)?.[1]);
  const parar = () => new Promise<void>((ok) => (filho.once("exit", () => ok()), filho.kill("SIGTERM")));
  return { linha, porta, parar };
}

const enderecoExterno = Object.values(networkInterfaces())
  .flat()
  .find((i) => i && i.family === "IPv4" && !i.internal)?.address;

describe("principal.ts", () => {
  it("não imprime a senha no log de início", async () => {
    const p = await iniciar({ PORTAL_LOGIN: "demo", PORTAL_SENHA: "segredo-que-nao-pode-vazar" });
    try {
      assert.match(p.linha, /Portal falso em http:\/\/127\.0\.0\.1:\d+/);
      assert.match(p.linha, /login demo/);
      assert.doesNotMatch(p.linha, /segredo-que-nao-pode-vazar/);
      assert.doesNotMatch(p.linha, /demo123/);
    } finally {
      await p.parar();
    }
  });

  it("HOST padrão é 127.0.0.1: a porta não aceita conexões pelo endereço externo da máquina", { skip: enderecoExterno ? false : "sem interface de rede externa" }, async () => {
    const p = await iniciar({});
    try {
      const local = await fetch(`http://127.0.0.1:${p.porta}/api/_/conta/estado`, { headers: { "X-RC-Client": CLIENTE_PORTAL } });
      assert.equal(local.status, 401, "pelo loopback responde");
      await assert.rejects(() => fetch(`http://${enderecoExterno}:${p.porta}/api/_/conta/estado`, { signal: AbortSignal.timeout(2000) }));
    } finally {
      await p.parar();
    }
  });

  it("com HOST=0.0.0.0 (o que o Compose define) aceita pelo endereço externo", { skip: enderecoExterno ? false : "sem interface de rede externa" }, async () => {
    const p = await iniciar({ HOST: "0.0.0.0" });
    try {
      const r = await fetch(`http://${enderecoExterno}:${p.porta}/api/_/conta/estado`, { headers: { "X-RC-Client": CLIENTE_PORTAL }, signal: AbortSignal.timeout(2000) });
      assert.equal(r.status, 401);
    } finally {
      await p.parar();
    }
  });

  it("lê as variáveis novas (RELOGIO=manual, RELOGIO_PROTOCOLO, EMPATES, CONTA_V2, RETRY_AFTER...)", async () => {
    const p = await iniciar({
      RELOGIO: "manual",
      RELOGIO_PROTOCOLO: "manual",
      EMPATES: "instavel",
      MUTACAO_ATUALIZADO_EM: "agora",
      CONTA_V2: "403",
      CONTA_RENOVAR: "1",
      RETRY_AFTER: "1",
      ATUALIZADO_DESDE_ESTRITO: "1",
      COOKIE_EXPIRACAO: "absoluta",
    });
    try {
      assert.match(p.linha, /protocolo manual/);
      const estado = await (await fetch(`http://127.0.0.1:${p.porta}/_controle/estado`)).json();
      assert.deepEqual(estado.efeitoConta, { v2: "403", renovar: true });
      assert.equal(estado.retryAfter, true);
      assert.equal(estado.modoRelogio, "manual");
      assert.equal(estado.protocoloRelogio, "manual");
    } finally {
      await p.parar();
    }
  });

  it("JANELA_MIN_MS, JANELA_MAX_MS e JANELA_MUDA_S ligam a janela variável do limite", async () => {
    const p = await iniciar({ JANELA_MIN_MS: "2000", JANELA_MAX_MS: "13000", JANELA_MUDA_S: "120" });
    try {
      const estado = await (await fetch(`http://127.0.0.1:${p.porta}/_controle/estado`)).json();
      assert.deepEqual(estado.janelaVariavel, { minMs: 2000, maxMs: 13_000, mudaACadaMs: 120_000 });
      assert.ok(estado.janelaAtualMs >= 2000 && estado.janelaAtualMs <= 13_000);
    } finally {
      await p.parar();
    }
  });

  it("valor inválido numa variável de enumeração derruba o início com mensagem clara", async () => {
    await assert.rejects(() => iniciar({ EMPATES: "talvez" }), /EMPATES inválida/);
  });
});
