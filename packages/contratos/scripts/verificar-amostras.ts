/**
 * Valida cada resposta real salva em `amostras-api/` contra o schema correspondente
 * e aponta campos que vieram na resposta mas o schema não conhece.
 *
 * Uso: pnpm verificar-amostras  (na raiz do repositório)
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  CabecalhosLimite,
  ContaEstado,
  ContaPerfil,
  EntregaDetalhe,
  EnvioInfo,
  ErroApi,
  ListaEntregas,
  PainelResumo,
  RespostaSessao,
  STATUS_CONHECIDOS,
  TIPOS_OCORRENCIA_CONHECIDOS,
} from "../src/index.ts";

const PASTA = join(import.meta.dirname, "../../../amostras-api");

/** Nome do arquivo (sem extensão) → schema esperado para o corpo. */
const schemaPorArquivo: [RegExp, z.ZodType][] = [
  [/^auth_(sessao|renovar)$/, RespostaSessao],
  [/^conta_estado$/, ContaEstado],
  [/^conta_perfil$/, ContaPerfil],
  [/^envio_get$/, EnvioInfo],
  [/^painel_resumo$/, PainelResumo],
  [/^entregas_lista(_.+)?$/, ListaEntregas],
  [/^entrega_detalhe_inexistente$/, ErroApi],
  [/^entrega_detalhe_.+$/, EntregaDetalhe],
];

/** Caminhos de campos presentes em `bruto` que o schema descartou (desconhecidos). */
function camposDesconhecidos(bruto: unknown, validado: unknown, caminho = ""): string[] {
  if (Array.isArray(bruto) && Array.isArray(validado)) {
    return bruto.flatMap((b, i) => camposDesconhecidos(b, validado[i], `${caminho}[${i}]`));
  }
  if (bruto && typeof bruto === "object" && validado && typeof validado === "object") {
    return Object.entries(bruto).flatMap(([k, v]) =>
      k in validado
        ? camposDesconhecidos(v, (validado as Record<string, unknown>)[k], `${caminho}.${k}`)
        : [`${caminho}.${k}`],
    );
  }
  return [];
}

const status = new Set<string>(STATUS_CONHECIDOS);
const tipos = new Set<string>(TIPOS_OCORRENCIA_CONHECIDOS);
let falhas = 0;

for (const arquivo of readdirSync(PASTA).filter((f) => f.endsWith(".json")).sort()) {
  const nome = arquivo.replace(/\.json$/, "");
  const amostra = JSON.parse(readFileSync(join(PASTA, arquivo), "utf8"));
  const schema = schemaPorArquivo.find(([re]) => re.test(nome))?.[1];
  if (!schema) {
    console.log(`?  ${nome}: sem schema mapeado`);
    continue;
  }

  const r = schema.safeParse(amostra.corpo);
  if (!r.success) {
    falhas++;
    console.log(`✗  ${nome}\n${z.prettifyError(r.error)}`);
    continue;
  }

  const avisos: string[] = [];
  const extras = camposDesconhecidos(amostra.corpo, r.data);
  if (extras.length) avisos.push(`campos desconhecidos: ${extras.join(", ")}`);

  // Valores de enum fora da lista conhecida: passam, mas merecem atenção.
  const texto = JSON.stringify(amostra.corpo);
  for (const [, s] of texto.matchAll(/"status":"([^"]+)"/g)) if (!status.has(s)) avisos.push(`status novo: ${s}`);
  for (const [, t] of texto.matchAll(/"tipo":"([^"]+)"/g)) if (!tipos.has(t)) avisos.push(`tipo de ocorrência novo: ${t}`);

  const cab = Object.fromEntries(Object.entries(amostra.headers).map(([k, v]) => [k.toLowerCase(), v]));
  const limite = CabecalhosLimite.safeParse(cab);
  const sufixo = limite.success ? `  [limite ${limite.data["x-ratelimit-remaining"]}/${limite.data["x-ratelimit-limit"]}]` : "";

  console.log(`${avisos.length ? "!" : "✓"}  ${nome}${sufixo}${avisos.map((a) => `\n     ${a}`).join("")}`);
}

console.log(falhas ? `\n${falhas} amostra(s) reprovada(s).` : "\nTodas as amostras passaram.");
process.exitCode = falhas ? 1 : 0;
