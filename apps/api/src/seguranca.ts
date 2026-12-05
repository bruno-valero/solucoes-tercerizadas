/**
 * Segunda barreira contra segredos e dados estranhos vindos do coletor.
 *
 * O coletor já não deveria gravar segredos em texto livre (erros, motivos, detalhes de alerta),
 * mas a API não confia nisso: tudo que é texto livre passa por `redigir` ao ser lido, e os
 * contadores só saem se forem números. Também garante que um valor de forma inesperada
 * (ex.: `alertas.detalhes` que não é objeto) nunca faça a validação da resposta falhar.
 */

export const REDIGIDO = "<REDIGIDO>";

/** Padrões de segredo do portal, do mais específico ao mais geral. */
const PADROES: RegExp[] = [
  // JWT (token de acesso): três blocos base64url, o primeiro começando com o cabeçalho `eyJ`.
  /eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g,
  // Cabeçalhos de cookie inteiros (até o fim da linha).
  /\b(?:set-cookie|cookie)\s*:[^\n]*/gi,
  // Cookie de renovação da sessão.
  /\brc_rt\s*=\s*[^;\s,]+/gi,
  // Authorization: Bearer <token>.
  /\bbearer\s+[\w.~+/=-]+/gi,
  // Página de envio do repositório: o `envio_link` é o segredo no caminho.
  /\/envio\/[^\s"'?#)\]}]+/gi,
];

/** Troca padrões de segredo por `<REDIGIDO>` em um texto. */
export function redigir(texto: string): string {
  return PADROES.reduce((t, p) => t.replace(p, REDIGIDO), texto);
}

/** Limita o tamanho de um texto livre que vai para a faixa de aviso (já redigido). */
export const textoCurto = (texto: string, max = 300): string => (texto.length > max ? `${texto.slice(0, max)}…` : texto);

export const redigirOuNulo = (texto: string | null | undefined): string | null => (typeof texto === "string" ? redigir(texto) : null);

/** Aplica `redigir` a todas as strings de um valor JSON (chaves e valores), em qualquer profundidade. */
export function redigirJson(valor: unknown, profundidade = 0): unknown {
  if (typeof valor === "string") return redigir(valor);
  if (profundidade > 8) return null;
  if (Array.isArray(valor)) return valor.map((v) => redigirJson(v, profundidade + 1));
  if (typeof valor === "object" && valor !== null) {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [redigir(k), redigirJson(v, profundidade + 1)]));
  }
  return valor;
}

/** `alertas.detalhes`: sempre um objeto (qualquer outra coisa vira `{}`), com segredos redigidos. */
export function detalhesSeguros(valor: unknown): Record<string, unknown> {
  if (typeof valor !== "object" || valor === null || Array.isArray(valor)) return {};
  return redigirJson(valor) as Record<string, unknown>;
}

/** Chaves de contadores que nunca saem, mesmo numéricas. */
const CHAVE_SECRETA = /token|cookie|senha|password|link|secret|segredo/i;

/**
 * `estado_coletor.contadores`: só números finitos (lista permitida). Valores aninhados saem
 * achatados (`grupo.chave`); textos, booleanos, nulos e arrays são descartados.
 */
export function contadoresNumericos(valor: unknown): Record<string, number> {
  const saida: Record<string, number> = {};
  const percorrer = (v: unknown, prefixo: string, profundidade: number) => {
    if (typeof v !== "object" || v === null || Array.isArray(v) || profundidade > 4) return;
    for (const [chave, item] of Object.entries(v)) {
      if (CHAVE_SECRETA.test(chave)) continue;
      const nome = prefixo ? `${prefixo}.${chave}` : chave;
      if (typeof item === "number" && Number.isFinite(item)) saida[nome] = item;
      else percorrer(item, nome, profundidade + 1);
    }
  };
  percorrer(valor, "", 0);
  return saida;
}
