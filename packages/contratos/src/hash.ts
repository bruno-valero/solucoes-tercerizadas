/**
 * Impressão digital de uma entrega da LISTA, usada pela reconciliação
 * (coluna `entregas.hash_lista`).
 *
 * Só entram os campos do contrato (`EntregaResumo`, recursivamente), com as chaves em ordem
 * alfabética. Campos desconhecidos ficam de fora: eles continuam guardados no JSON bruto,
 * mas um campo novo no portal não muda o hash de todas as entregas de uma vez (o que faria
 * a reconciliação pedir milhares de detalhes). A ordem das chaves no JSON do portal também
 * não importa.
 *
 * Recebe o JSON BRUTO (não o resultado do parse): funciona também para itens que não
 * passaram na validação (formato inesperado), e os valores entram exatamente como o
 * portal os enviou.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { EntregaResumo } from "./portal.ts";

function desembrulhar(schema: z.ZodType): z.ZodType {
  let atual: z.ZodType = schema;
  while (atual instanceof z.ZodNullable || atual instanceof z.ZodOptional) {
    atual = atual.unwrap() as z.ZodType;
  }
  return atual;
}

/** Projeta `valor` nos campos de `schema`, com chaves ordenadas. Fora de objetos, devolve o valor. */
export function projetarNoContrato(schema: z.ZodType, valor: unknown): unknown {
  const s = desembrulhar(schema);
  if (s instanceof z.ZodObject && typeof valor === "object" && valor !== null && !Array.isArray(valor)) {
    const forma = s.shape as Record<string, z.ZodType>;
    const origem = valor as Record<string, unknown>;
    const saida: Record<string, unknown> = {};
    for (const chave of Object.keys(forma).sort()) {
      if (Object.hasOwn(origem, chave)) saida[chave] = projetarNoContrato(forma[chave]!, origem[chave]);
    }
    return saida;
  }
  return valor;
}

/** sha256 (hex) dos campos do contrato de uma entrega da lista. */
export function hashEntregaLista(bruto: unknown): string {
  const canonico = JSON.stringify(projetarNoContrato(EntregaResumo, bruto));
  return createHash("sha256").update(canonico).digest("hex");
}
