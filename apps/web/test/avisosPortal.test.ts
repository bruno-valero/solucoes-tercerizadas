/** Regra de exibição da faixa de aviso do portal (domínio, sem React). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AvisoPortalApi, RotaSaudeApi } from "@rotacerta/contratos/api";
import { avisosDaSincronizacao, faixasDoPortal, type AvisoPortal } from "../src/dominio/avisosPortal.ts";

const hora = (iso: string) => (iso === "2026-12-05T12:12:00.000Z" ? "09:12" : `H(${iso})`);
const mudanca: AvisoPortal = { id: 1, tipo: "mudanca_no_portal", rota: "lista", evidencia: "campo ultima_ocorrencia ausente", desde: "2026-12-05T12:12:00.000Z" };
const descontinuacao: AvisoPortal = { id: 2, tipo: "portal_descontinuacao", rota: "detalhe", evidencia: "Sun, 31 Dec 2026 23:59:59 GMT", desde: "2026-12-05T12:12:00.000Z" };

describe("faixasDoPortal", () => {
  it("sem alertas abertos não há faixa (some quando o alerta é resolvido)", () => {
    assert.deepEqual(faixasDoPortal([], hora), []);
  });

  it("mudança técnica: faixa vermelha com a rota, a evidência e a hora", () => {
    const [f, ...resto] = faixasDoPortal([mudanca], hora);
    assert.equal(resto.length, 0);
    assert.equal(f!.gravidade, "erro");
    assert.equal(
      f!.texto,
      "O portal parece ter mudado algo técnico (rota lista: campo ultima_ocorrencia ausente). Os dados podem estar desatualizados desde 09:12. É preciso estudar a mudança.",
    );
  });

  it("descontinuação: faixa amarela de aviso, sem dizer que os dados estão velhos", () => {
    const [f] = faixasDoPortal([descontinuacao], hora);
    assert.equal(f!.gravidade, "alerta");
    assert.match(f!.texto, /O portal anunciou a descontinuação de rota detalhe \(Sun, 31 Dec 2026/);
    assert.doesNotMatch(f!.texto, /desatualizados/);
  });

  it("mudança vem antes de descontinuação, mesmo se chegar depois", () => {
    const faixas = faixasDoPortal([descontinuacao, mudanca], hora);
    assert.deepEqual(faixas.map((f) => f.gravidade), ["erro", "alerta"]);
    assert.equal(new Set(faixas.map((f) => f.chave)).size, 2, "chaves únicas");
  });

  it("tolera rota e evidência ausentes", () => {
    const [m] = faixasDoPortal([{ ...mudanca, rota: null, evidencia: null }], hora);
    assert.match(m!.texto, /\(rota não identificada\)\. Os dados/);
    const [d] = faixasDoPortal([{ ...descontinuacao, rota: null, evidencia: null }], hora);
    assert.match(d!.texto, /descontinuação de um recurso\. Planeje/);
  });

  it("tipo desconhecido não gera faixa", () => {
    assert.deepEqual(faixasDoPortal([{ ...mudanca, tipo: "outro_alerta" }], hora), []);
  });
});

describe("falhas técnicas de rota", () => {
  const falha = (rota: string, extra: Partial<AvisoPortal> = {}): AvisoPortal => ({
    id: 0,
    tipo: "falha_tecnica",
    rota,
    evidencia: null,
    desde: "2026-12-05T12:12:00.000Z", // 09:12
    ultimo_sucesso_em: "2026-12-05T12:00:00.000Z",
    ultimo_erro: "HTTP 500",
    ...extra,
  });
  const hora2 = (iso: string) => ({ "2026-12-05T12:12:00.000Z": "09:12", "2026-12-05T12:00:00.000Z": "09:00", "2026-12-05T12:30:00.000Z": "09:30" })[iso] ?? iso;

  it("todas as faixas levam o mesmo título", () => {
    const faixas = faixasDoPortal([mudanca, descontinuacao, falha("conta")], hora);
    assert.equal(faixas.length, 3);
    assert.ok(faixas.every((f) => f.titulo === "Falha ou mudança técnica no portal"));
  });

  it("lista: vermelha, com a consequência e o último sucesso como 'desatualizada desde'", () => {
    const [f] = faixasDoPortal([falha("lista")], hora2);
    assert.equal(f!.gravidade, "erro");
    assert.equal(
      f!.texto,
      "A rota da lista está falhando desde 09:12 (último erro: HTTP 500). Mudanças e entregas novas não estão chegando; a lista pode estar desatualizada desde 09:00.",
    );
  });

  it("sem sucesso anterior, 'desatualizada desde' usa o início da falha", () => {
    const [f] = faixasDoPortal([falha("lista", { ultimo_sucesso_em: null, ultimo_erro: null })], hora2);
    assert.match(f!.texto, /falhando desde 09:12\. Mudanças.*desatualizada desde 09:12\.$/);
  });

  it("detalhe e conta: amarelas, com a consequência de cada uma", () => {
    const [d] = faixasDoPortal([falha("detalhe")], hora2);
    assert.equal(d!.gravidade, "alerta");
    assert.match(d!.texto, /históricos de entregas que mudaram podem estar incompletos desde 09:00; status e demais campos seguem atualizados pela lista\.$/);
    const [c] = faixasDoPortal([falha("conta")], hora2);
    assert.equal(c!.gravidade, "alerta");
    assert.match(c!.texto, /estado da conta não está confirmado desde 09:00\.$/);
  });

  it("login e renovar juntas: UMA faixa vermelha; só uma delas: amarela", () => {
    const juntas = faixasDoPortal([falha("login"), falha("renovar", { desde: "2026-12-05T12:30:00.000Z", ultimo_sucesso_em: null })], hora2);
    assert.equal(juntas.length, 1);
    assert.equal(juntas[0]!.gravidade, "erro");
    assert.match(juntas[0]!.texto, /login e de renovação.*falhando desde 09:30.*Se a sessão expirar, a sincronização para; os dados podem ficar desatualizados a partir de 09:30\.$/);
    const so = faixasDoPortal([falha("login")], hora2);
    assert.equal(so.length, 1);
    assert.equal(so[0]!.gravidade, "alerta");
    assert.equal(faixasDoPortal([falha("renovar")], hora2)[0]!.gravidade, "alerta");
  });

  it("painel e rotas desconhecidas não geram faixa", () => {
    assert.deepEqual(faixasDoPortal([falha("painel"), falha("outra")], hora2), []);
  });

  it("no máximo uma faixa por rota: a mudança técnica vence a falha da mesma rota", () => {
    const faixas = faixasDoPortal([falha("lista"), mudanca, falha("detalhe")], hora2);
    assert.equal(faixas.length, 2);
    assert.ok(faixas.some((f) => f.chave === "mudanca-1"));
    assert.ok(!faixas.some((f) => f.chave === "falha-lista"));
    assert.ok(faixas.some((f) => f.chave === "falha-detalhe"), "outra rota continua");
  });

  it("vermelhas antes de amarelas", () => {
    const faixas = faixasDoPortal([falha("conta"), descontinuacao, falha("lista")], hora2);
    assert.deepEqual(faixas.map((f) => f.gravidade), ["erro", "alerta", "alerta"]);
  });

  it("some quando a API deixa de enviar o aviso (rota voltou a ok)", () => {
    assert.deepEqual(faixasDoPortal([], hora2), []);
  });
});

describe("avisos dos tooltips de sincronização", () => {
  const desde = "2026-12-05T12:12:00.000Z";
  const rota = (nome: string, estado: string, erro: string | null): RotaSaudeApi => ({
    rota: nome, estado, desde, ultimo_sucesso_em: null, ultima_falha_em: desde,
    falhas_consecutivas: estado === "falhando" ? 1 : 0, ultimo_erro: erro, latencia_ms: null,
  });
  const aviso = (nome: string | null, tipo: string, status: number | null, erro: string | null): AvisoPortalApi => ({
    id: 1, rota: nome, tipo, status, codigo: null, evidencia: null, desde, ultimo_em: desde,
    ultimo_sucesso_em: null, ultimo_erro: erro, falhas_consecutivas: null,
  });

  it("mostra o 500 ativo da lista e mantém falhas de histórico restritas à entrega", () => {
    assert.deepEqual(avisosDaSincronizacao({
      rotas: [rota("lista", "falhando", "500 erro_interno"), rota("detalhe", "falhando", "HTTP 503"), rota("painel", "falhando", "500")],
      avisos_portal: [],
    }), {
      lista: ["Falha na consulta da lista do portal (HTTP 500)"],
      entrega: ["Falha na consulta da lista do portal (HTTP 500)", "Falha na consulta dos históricos no portal (HTTP 503)"],
    });
  });

  it("prioriza mudança confirmada pelo detector e evita duplicar o aviso da rota", () => {
    assert.deepEqual(avisosDaSincronizacao({
      rotas: [rota("lista", "falhando", "404"), rota("detalhe", "ok", null)],
      avisos_portal: [aviso("lista", "falha_tecnica", null, "404"), aviso("lista", "mudanca_no_portal", 404, null)],
    }), {
      lista: ["Possível mudança na API da lista do portal (HTTP 404)"],
      entrega: ["Possível mudança na API da lista do portal (HTTP 404)"],
    });
  });

  it("não conserva erros já recuperados ou de serviços que não afetam esses dados", () => {
    assert.deepEqual(avisosDaSincronizacao({
      rotas: [rota("lista", "ok", "500"), rota("painel", "falhando", "500"), rota("conta", "falhando", "500")],
      avisos_portal: [aviso("painel", "mudanca_no_portal", 404, null), aviso("lista", "portal_descontinuacao", null, null)],
    }), { lista: [], entrega: [] });
  });

  it("aceita o aviso persistente mesmo sem o registro da rota e aceita mudança sem rota identificada", () => {
    assert.deepEqual(avisosDaSincronizacao({
      rotas: [],
      avisos_portal: [aviso(null, "mudanca_no_portal", null, null), aviso("detalhe", "falha_tecnica", null, null)],
    }), {
      lista: ["Possível mudança na API do portal"],
      entrega: ["Possível mudança na API do portal", "Falha na consulta dos históricos no portal"],
    });
  });
});
