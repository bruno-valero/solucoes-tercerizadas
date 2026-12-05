# Etapa 9: reconciliação completa (plano)

Plano específico da etapa 9 ([`../plano/etapas.md`](../plano/etapas.md)). Decisões de origem: seção "Reconciliação" de [`../plano/sincronizacao.md`](../plano/sincronizacao.md) e I10/I11 de [`../modelo/invariantes.md`](../modelo/invariantes.md). Depende do commit do trabalho do Codex no coletor (`sincronizador.ts`, `repositorio.ts`).

## O que ela resolve (e o incremental não)

| Caso | Por que o incremental não vê | Como a reconciliação pega |
|---|---|---|
| Campo corrigido sem ocorrência nova (valor, previsão, destinatário) | `atualizado_em` não avança | a lista traz o valor novo; o hash dos campos do contrato muda |
| Ocorrência retroativa que vira a última | `atualizado_em` fica abaixo de `marca − margem` | `ultima_ocorrencia` e `atualizado_em` mudam: o hash muda |
| Ocorrência retroativa **no meio** do histórico | nem a lista muda (a última continua a mesma) | só relendo o detalhe: releitura das **não finais** a cada varredura (abaixo) |
| Entrega removida | não aparece em lista nenhuma | falta na varredura completa **e** o detalhe dá 404 da aplicação |
| Divergência de contagem | — | conferência com `/v2/painel/resumo` (I10) |

## Varredura

- **Mesma leitura da fase A:** `ordenar=-criado_em`, o `por_pagina` devolvido, offset persistido em `varredura_offset`, `varredura_id` novo a cada varredura, `visto_varredura` em cada entrega (o princípio de paginação vale igual; [`../modelo/paginacao.md`](../modelo/paginacao.md)).
- **Por item:** a gravação da lista já compara o hash. Hash diferente → grava os campos (o bruto vem da lista) e, se `ultima_ocorrencia` ou `atualizado_em` mudaram, enfileira o detalhe com **prioridade 4**. Hash igual → só `visto_em` e `visto_varredura`.
- **Não finais:** ao fim de cada varredura, enfileirar o detalhe das entregas **não finais** (prioridade 4). Hoje são ~30 de ~2 mil (95% estão em estado final), então custa ~30 requisições e cobre a ocorrência retroativa no meio do histórico de quem ainda está em movimento. As finais não são relidas: em 2.015 históricos, nenhuma ocorrência veio depois de um estado final.
- **Prioridade:** a página da varredura é o trabalho de menor prioridade do escalonador (interface > incremental > fila 1 > fase A > fila 2–4 > varredura). Ela nunca atrasa o incremental.
- **Quando:** só depois da carga inicial (fase A concluída e fila 2–3 vazia); depois, a cada `RECONCILIACAO_INTERVALO_S` contado do fim da anterior (padrão **900 s**; `MODO_COLETOR=repouso` dobra).

## Custo (bom cliente)

- ~2.000 entregas ÷ 50 = **~41 páginas por varredura** + ~30 detalhes de não finais + 1 painel ≈ 72 requisições a cada 15 min, ou ~5 por minuto.
- Com o limite medido em 05/12 (40 por janela de 3 a 13 s; o coletor usa 50%, ~3 por segundo), a varredura leva **~15–25 s** de tráfego espalhado entre os ciclos do incremental.
- O incremental em regime já faz 2–6 requisições por minuto; a reconciliação soma menos que isso.

## Ausentes

1. Uma varredura **completa e sem erro** (`varredura_teve_erro = false`; qualquer falha de página marca erro e cancela esta etapa nesta rodada).
2. Candidatas: entregas não ausentes com `visto_varredura` < a varredura atual **e** `criado_em` anterior a `varredura_iniciada_em` (as criadas durante a varredura podem não ter sido vistas).
3. Cada candidata: detalhe com prioridade 4. **404 com o envelope da aplicação** (`{"erro":"nao_encontrado"}`) → `ausente_no_portal = true`, `ausente_desde = now()`, alerta `ausente:<código>`. **404 `{"detail":"Not Found"}`** é rota inexistente: mudança técnica, nunca ausência. 200 → volta a ser normal.
4. Reaparecer em qualquer leitura da lista → `ausente_no_portal = false`, alerta resolvido.

A interface já esconde as ausentes por padrão e as lista na página Sincronização.

## Conferência com o painel (I10)

- Ao fim da varredura, **1** `GET /v2/painel/resumo`; gravar só `por_status` em `painel_por_status` (sem os indicadores).
- Comparar com `count(*)` por status das entregas não ausentes. Diferença em **2 varreduras seguidas** (`contagem_divergente_ciclos`) → alerta `contagem_divergente` com os status e as diferenças; igualdade zera o contador e resolve o alerta.
- O total da lista (`total`) contra a soma de `por_status`: coerência do próprio portal, só registrada no log.

## Logs (para a demo)

```
[reconciliacao] varredura 7 começando (~41 páginas; a última foi há 15 min)
[reconciliacao] varredura 7 concluída em 18 s: 2.016 entregas, 3 divergências (2 de campos, 1 de histórico), 0 candidatas a ausente; painel confere (7 status)
[reconciliacao] RC... ausente no portal (404 no detalhe depois de uma varredura completa)
[reconciliacao] contagem diferente do painel pela 2ª varredura seguida: entregue 1.745 × 1.746
```

## Testes de cenário (completam a etapa 7)

Contra o portal falso, com o critério I11 (base = portal):
- `mudanca_silenciosa` é pega em **uma** varredura (hoje o teste a marca como coberta pela etapa 9);
- `remover_entrega` → ausente só depois de varredura completa + 404; desfazer a remoção → volta ao normal;
- `ocorrencia_retroativa` no meio do histórico de uma não final → corrigida pela releitura das não finais;
- 503 ou 429 no meio da varredura → nenhuma entrega marcada ausente nessa rodada;
- `campo_novo` → nenhum detalhe extra enfileirado (o hash ignora campos desconhecidos);
- painel com contagem diferente em uma varredura não alerta; em duas seguidas, alerta;
- reinício no meio da varredura retoma pelo `varredura_offset`.

## O que muda no código

- **Coletor:** `sincronizador.ts` ganha o estado "reconciliação" (reaproveitando a leitura paginada da fase A) e a etapa de ausentes; `repositorio.ts` ganha as consultas de candidatas e a marcação de ausência; `config.ts`, as variáveis `RECONCILIACAO_INTERVALO_S` e `RECONCILIACAO_RELER_NAO_FINAIS` (padrão ligado).
- **Banco:** nenhuma migração prevista. As colunas já existem (`varredura_*`, `visto_varredura`, `ausente_*`, `painel_por_status`, `contagem_divergente_ciclos`, `ultima_reconciliacao_em`).
- **Interface:** a página Sincronização já lê `ultima_reconciliacao_em`, ausentes e a contagem local × painel; conferir se mostra o estado da varredura em andamento.

## Decisões em aberto (para o candidato)

1. **Intervalo:** 15 min (proposto) ou outro valor? Mais curto pega mudanças silenciosas mais rápido na demo; mais longo é mais leve.
2. **Releitura das não finais a cada varredura:** ligar por padrão (proposto)? Custa ~30 requisições a cada 15 min.
3. **Ocorrência retroativa no meio do histórico de uma entrega final:** não coberta (não relemos as finais). Aceitar como limitação documentada (proposto) ou reler as finais aos poucos (ex.: 50 por varredura, rodízio)?
