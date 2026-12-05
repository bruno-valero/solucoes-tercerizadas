import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { EntregaResumo, hashEntregaLista } from "../src/index.ts";

// Uma entrega real da lista (amostras-api/entregas_lista.json).
const amostra = JSON.parse(
  readFileSync(new URL("../../../amostras-api/entregas_lista.json", import.meta.url), "utf8"),
);
const item: Record<string, any> = amostra.corpo.itens[0];

test("a amostra é uma entrega válida da lista", () => {
  assert.equal(EntregaResumo.safeParse(item).success, true);
});

test("campo desconhecido (no topo ou aninhado) não muda o hash", () => {
  const comExtras = {
    ...item,
    transportadora: "X",
    destinatario: { ...item.destinatario, cep: "01000-000" },
  };
  assert.equal(hashEntregaLista(comExtras), hashEntregaLista(item));
});

test("a ordem das chaves não muda o hash", () => {
  const invertido = Object.fromEntries(Object.entries(item).reverse());
  assert.equal(hashEntregaLista(invertido), hashEntregaLista(item));
});

test("mudança em campo do contrato muda o hash", () => {
  assert.notEqual(hashEntregaLista({ ...item, valor_frete: item.valor_frete + 1 }), hashEntregaLista(item));
  assert.notEqual(
    hashEntregaLista({ ...item, destinatario: { ...item.destinatario, cidade: "Outra" } }),
    hashEntregaLista(item),
  );
  assert.notEqual(
    hashEntregaLista({ ...item, ultima_ocorrencia: { ...item.ultima_ocorrencia, descricao: "outra" } }),
    hashEntregaLista(item),
  );
});

test("funciona com item fora do formato (campo ausente ou de outro tipo)", () => {
  const { nota_fiscal: _, ...semNota } = item;
  assert.notEqual(hashEntregaLista(semNota), hashEntregaLista(item));
  assert.notEqual(hashEntregaLista({ ...item, volumes: "3" }), hashEntregaLista(item));
  assert.match(hashEntregaLista({ codigo_rastreio: "RC1" }), /^[0-9a-f]{64}$/);
});
