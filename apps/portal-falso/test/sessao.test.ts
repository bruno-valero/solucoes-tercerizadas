/** Cabeçalho de cliente, login, renovação com rotação de cookie, expiração do token e limite de login. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROTOCOLO_MANUAL, subir } from "../apoio/ajuda.ts";

const CLIENTE_RECUSADO = { erro: "cliente_nao_suportado", mensagem: "Cliente não suportado." };

describe("X-RC-Client", async () => {
  const c = await subir(PROTOCOLO_MANUAL);
  const { token, cookie } = await c.entrar();

  it("valor errado ou ausente responde 400 em todas as rotas, inclusive /auth/*", async () => {
    const rotas: [string, string, object?][] = [
      ["POST", "/api/_/auth/sessao", { login: "demo", senha: "demo123" }],
      ["POST", "/api/_/auth/renovar"],
      ["POST", "/api/_/auth/sair"],
      ["GET", "/api/_/conta/estado"],
      ["GET", "/api/_/v2/entregas"],
      ["GET", "/api/_/v2/entregas/RCQUALQUER"],
      ["GET", "/api/_/v2/painel/resumo"],
      ["GET", "/api/_/rota-que-nao-existe"],
    ];
    for (const cliente of ["rotacerta-sync/0.1", "portal-web/3.4.0", null]) {
      for (const [metodo, caminho, corpo] of rotas) {
        const r = await c.pedir(metodo, caminho, { cliente, token, cookie, ...(corpo ? { corpo } : {}) });
        assert.equal(r.status, 400, `${metodo} ${caminho} com ${String(cliente)}`);
        assert.deepEqual(r.corpo, CLIENTE_RECUSADO);
        assert.equal(r.cookie, undefined, "não pode definir cookie");
      }
    }
  });
});

describe("login", async () => {
  const c = await subir(PROTOCOLO_MANUAL);

  it("aceita as credenciais e define o cookie HttpOnly com o caminho e a idade do real", async () => {
    const r = await c.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.liberado, true);
    assert.match(r.headers.getSetCookie()[0] as string, /HttpOnly/);
    assert.match(r.headers.getSetCookie()[0] as string, /Path=\/api\/_\/auth/);
    assert.match(r.headers.getSetCookie()[0] as string, /Max-Age=28800/);
  });

  it("senha ou login errados dão credenciais_invalidas", async () => {
    for (const corpo of [{ login: "demo", senha: "errada" }, { login: "outro", senha: "demo123" }]) {
      const r = await c.pedir("POST", "/api/_/auth/sessao", { corpo });
      assert.equal(r.status, 401);
      assert.equal(r.corpo.erro, "credenciais_invalidas");
      assert.equal(typeof r.corpo.mensagem, "string");
    }
  });

  it("corpo ausente ou inválido dá 400", async () => {
    assert.equal((await c.pedir("POST", "/api/_/auth/sessao")).status, 400);
    assert.equal((await c.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo" } })).status, 400);
  });

  it("rotas autenticadas sem token ou com token adulterado dão 401", async () => {
    assert.equal((await c.pedir("GET", "/api/_/conta/estado")).status, 401);
    const { token } = await c.entrar();
    const adulterado = token.slice(0, -3) + "AAA";
    const r = await c.get("/api/_/conta/estado", adulterado);
    assert.equal(r.status, 401);
    assert.equal(r.corpo.erro, "token_invalido");
  });

  it("acesso_expirado quando a conta está encerrada e conta_nao_ativada quando não ativada", async () => {
    const x = await subir(PROTOCOLO_MANUAL);
    x.portal.controle.conta.definir({ encerrado: true });
    let r = await x.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(r.corpo.erro, "acesso_expirado");
    x.portal.controle.conta.definir({ encerrado: false, ativada: false });
    r = await x.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(r.corpo.erro, "conta_nao_ativada");
    // credencial errada não revela o estado da conta
    r = await x.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "x" } });
    assert.equal(r.corpo.erro, "credenciais_invalidas");
  });

  it("excesso de logins na janela dá limite_excedido (429), e a janela reinicia com o tempo", async () => {
    const x = await subir({ ...PROTOCOLO_MANUAL, limiteLogin: { max: 3, janelaMs: 60_000 } });
    for (let i = 0; i < 3; i++) {
      assert.equal((await x.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } })).status, 200);
    }
    const r = await x.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    assert.equal(r.status, 429);
    assert.equal(r.corpo.erro, "limite_excedido");
    assert.equal(r.headers.get("x-ratelimit-limit"), null, "login não envia cabeçalhos de limite");
    x.portal.controle.avancar(60_000);
    assert.equal((await x.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } })).status, 200);
  });
});

describe("renovação", async () => {
  const c = await subir(PROTOCOLO_MANUAL);

  it("troca o cookie e invalida o anterior (sessao_invalida)", async () => {
    const { cookie } = await c.entrar();
    const r1 = await c.pedir("POST", "/api/_/auth/renovar", { cookie });
    assert.equal(r1.status, 200);
    assert.ok(r1.cookie && r1.cookie !== cookie, "o cookie precisa mudar");
    const reuso = await c.pedir("POST", "/api/_/auth/renovar", { cookie });
    assert.equal(reuso.status, 401);
    assert.equal(reuso.corpo.erro, "sessao_invalida");
    // o cookie novo continua valendo, e gira de novo
    const r2 = await c.pedir("POST", "/api/_/auth/renovar", { cookie: r1.cookie as string });
    assert.equal(r2.status, 200);
    assert.notEqual(r2.cookie, r1.cookie);
  });

  it("sem cookie ou com cookie desconhecido dá 401 sessao_invalida", async () => {
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar")).corpo.erro, "sessao_invalida");
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie: "inventado" })).status, 401);
  });

  it("funciona com o token de acesso já vencido", async () => {
    const { token, cookie } = await c.entrar();
    c.portal.controle.avancar(10 * 60_000);
    assert.equal((await c.get("/api/_/conta/estado", token)).corpo.erro, "token_expirado");
    const r = await c.pedir("POST", "/api/_/auth/renovar", { token, cookie });
    assert.equal(r.status, 200);
    assert.equal((await c.get("/api/_/conta/estado", r.corpo.access_token)).status, 200);
  });

  it("o cookie vence depois de 8 horas", async () => {
    const { cookie } = await c.entrar();
    c.portal.controle.avancar(8 * 3_600_000 + 1000);
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie })).status, 401);
  });

  it("um segundo login não derruba a sessão anterior", async () => {
    const s1 = await c.entrar();
    const s2 = await c.entrar();
    assert.notEqual(s1.cookie, s2.cookie);
    assert.equal((await c.get("/api/_/conta/estado", s1.token)).status, 200);
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie: s1.cookie })).status, 200);
    assert.equal((await c.get("/api/_/conta/estado", s2.token)).status, 200);
  });

  it("sair encerra a sessão e limpa o cookie", async () => {
    const { token, cookie } = await c.entrar();
    const r = await c.pedir("POST", "/api/_/auth/sair", { cookie });
    assert.equal(r.status, 200);
    assert.match(r.headers.getSetCookie()[0] as string, /Max-Age=0/);
    assert.equal((await c.pedir("POST", "/api/_/auth/renovar", { cookie })).status, 401);
    assert.equal((await c.get("/api/_/conta/estado", token)).status, 401);
  });
});

describe("expiração do token", async () => {
  it("o token vale ~3 minutos e, vencido, responde 401 token_expirado em rota autenticada", async () => {
    const c = await subir(PROTOCOLO_MANUAL);
    const login = await c.pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
    const token = login.corpo.access_token as string;
    const segundos = (Date.parse(login.corpo.expira_em) - Date.parse(c.portal.controle.estado().agoraSimulada)) / 1000;
    assert.equal(segundos, 180);
    c.portal.controle.avancar(2 * 60_000 + 59_000);
    assert.equal((await c.get("/api/_/conta/estado", token)).status, 200);
    c.portal.controle.avancar(2000);
    const r = await c.get("/api/_/v2/entregas", token);
    assert.equal(r.status, 401);
    assert.equal(r.corpo.erro, "token_expirado");
  });

  it("a validade é configurável", async () => {
    const c = await subir({ ...PROTOCOLO_MANUAL, tokenTtlMs: 10_000 });
    const { token } = await c.entrar();
    c.portal.controle.avancar(9000);
    assert.equal((await c.get("/api/_/conta/estado", token)).status, 200);
    c.portal.controle.avancar(1000);
    assert.equal((await c.get("/api/_/conta/estado", token)).corpo.erro, "token_expirado");
  });
});
