# Etapa 9: reconciliação completa (plano)

Plano específico da etapa 9 ([`../plano/etapas.md`](../plano/etapas.md)), revisado por Haiku × Sonnet × Opus (veredito unânime: implementar com ajustes, já incorporados). Decisões de origem: seção "Reconciliação" de [`../plano/sincronizacao.md`](../plano/sincronizacao.md) e I10/I11 de [`../modelo/invariantes.md`](../modelo/invariantes.md). Depende do commit do trabalho do Codex no coletor (`sincronizador.ts`, `repositorio.ts`).

## O que ela resolve (e o incremental não)

| Caso | Por que o incremental não vê | Como a reconciliação pega |
|---|---|---|
| Campo corrigido sem ocorrência nova | `atualizado_em` não avança | a lista traz o valor novo; o hash dos campos do contrato muda |
| Ocorrência retroativa que vira a última, com `atualizado_em` abaixo da marca − margem | fica fora da janela do incremental | o hash muda; se `atualizado_em` regrediu, o caminho de regressão já existente confirma pelo detalhe (prioridade 1) |
| Ocorrência retroativa **no meio** do histórico (a última continua a mesma; pela I4 a lista não muda) | nem a lista muda | releitura dos detalhes das **não finais** a cada varredura |
| Entrega removida | não aparece em lista nenhuma | não vista na varredura completa **e** detalhe com 404 da aplicação |
| Contagem diferente do portal | — | conferência com `/v2/painel/resumo` (I10) |

## Varredura

- **Leitura:** extrair da fase A uma função "ler uma página por `-criado_em` com um `varredura_id`" (hoje `#paginaFaseA` está presa ao estado da fase A e mexe em `marca_incremental`). A varredura tem **estado próprio** (offset, total do início, passadas complementares, etapa: lendo, candidatas, painel) e **não toca** em `marca_incremental`.
- **Completa** quando todas as páginas foram lidas e a autoverificação passou (códigos vistos ≥ `total` do início, com até 3 passadas complementares, como a fase A). **Uma página que falha não cancela a varredura:** ela guarda o offset e retoma no mesmo `varredura_id`, inclusive depois de reinício. Só é descartada se passar de 30 min sem concluir. (Com 16% de 503 no real, "qualquer falha cancela" deixaria a varredura quase nunca completa: P ≈ 99,9% em 41 páginas.)
- **Por item:** a gravação da lista já compara o hash e devolve `pendente`; enfileirar o detalhe com **prioridade 4** quando `pendente`, **sem reabrir** itens `esgotada` (senão cada varredura reabriria os esgotados).
- **Não finais:** depois da leitura, enfileirar o detalhe das entregas não finais (prioridade 4). Hoje são 33 de 2.015 (98% são finais). As finais não são relidas: nenhuma ocorrência veio depois de um estado final em 2.015 históricos.
- **Prioridade:** a varredura é o trabalho de menor prioridade do escalonador (interface > incremental > fila 1 > fase A > fila 2–4 > varredura). O atraso máximo que ela impõe ao incremental é uma requisição em andamento.
- **Quando:** depois da carga inicial (fase A concluída, fila 2–3 vazia); depois, a cada `RECONCILIACAO_INTERVALO_S`, contado do fim da anterior (padrão na decisão 1 abaixo).

## Ausentes

1. **Candidatas** (só depois de uma varredura completa): entregas não ausentes com `visto_em` anterior ao início da varredura. As duas datas são do relógio do banco, sem misturar com o do portal. `visto_em` é gravado em toda leitura da lista, inclusive pelo incremental, então uma entrega vista só pelo incremental, ou criada durante a varredura, não vira candidata por engano. (Comparar por `visto_varredura` falharia com NULL.)
2. **Trava contra ausência em massa:** se o `total` da lista for 0, ou se as candidatas passarem de 5% da base, não marcar nenhuma e abrir o alerta `varredura_suspeita` (ex.: o portal devolvendo lista vazia em manutenção).
3. **Detalhe de cada candidata** (prioridade 4). A decisão é **pelo estado**, não pelo `motivo` do item da fila (que o dedupe pode trocar):
   - **404 com o envelope da aplicação** (`{"erro":"nao_encontrado"}`) **e** a entrega é candidata da última varredura completa → `ausente_no_portal = true`, `ausente_desde`, alerta `ausente:<código>`;
   - **404 `{"detail":"Not Found"}`** → mudança técnica (já tratado), nunca ausência; **404 em HTML ou sem corpo** → falha comum;
   - **200** → grava `visto_em` e `visto_varredura`, e limpa a ausência.
4. **Reaparecer** em qualquer leitura, da lista ou do detalhe, limpa a ausência e resolve o alerta. Hoje o caminho de regressão da lista e `gravarDetalhe` não limpam: corrigir.
5. Um 404 de pedido da interface ou do incremental, de entrega que não é candidata, só vai para o log.

## Conferência com o painel (I10)

- Depois de processar os detalhes das candidatas, **e logo depois de um ciclo do incremental** (o escalonador é serial e pode encadear): 1 `GET /v2/painel/resumo`, gravando só `por_status` em `painel_por_status`.
- Comparar com `count(*)` por status das não ausentes (status que falte num lado = 0; status nulo por formato inesperado, à parte).
- Alerta `contagem_divergente` só com **a mesma divergência** (mesmo status, mesma diferença) em **2 varreduras seguidas**; igualdade zera e resolve.
- A I10 nunca foi medida no real: na primeira varredura contra o portal real, conferir o resultado antes de confiar no alerta.

## Custo (bom cliente)

~41 páginas + ~33 detalhes de não finais + 1 painel ≈ **75 requisições por varredura**. O ritmo é 50% do limite anunciado, entre ~1,5 e 10 requisições por segundo conforme a janela (de 3 a 13 s em 05/12); a varredura leva de ~15 a ~50 s de tráfego espalhado entre os ciclos do incremental. *(Correção de 06/12: a "janela" era o tempo até a cota encher, e o ritmo em regime é ~0,67 req/s ([`portal.md`](../plano/portal.md#limite-de-requisições)); a varredura medida levou ~2 min.)* Com o intervalo de 15 min, são ~5 requisições por minuto, da mesma ordem de grandeza que o incremental.

## Logs (para a demo)

```
[reconciliacao] varredura 7 começando (a última terminou há 15 min)
[reconciliacao] varredura 7 concluída em 42 s: 2.016 entregas, 3 divergências; 0 candidatas a ausente; painel confere
[reconciliacao] RCXXXX ausente no portal (404 do detalhe depois de uma varredura completa)
[reconciliacao] contagem diferente do painel pela 2ª varredura seguida: entregue 1.745 × 1.746
```

## Testes de cenário (completam a etapa 7)

Executáveis com o portal falso atual:
- `mudanca_silenciosa` corrigida em uma varredura (hoje marcada como "coberta pela etapa 9");
- `remover_entrega` de entrega final e de não final → ausente; `desfazer` → volta (pela lista e pelo detalhe 200);
- entrega criada, vista pelo incremental e removida antes da varredura → ausente (o caso do NULL);
- `criar_entrega` durante a varredura → não vira candidata;
- `remover_entrega` acima do cursor e `empates: "instavel"` → nenhuma ausência falsa;
- `erro_500` e `servico_indisponivel_503` (probabilidade 0,16) durante a varredura → retoma pelo offset, conclui, ausentes corretas;
- falha `vazio` (lista com `total` 0) → nenhuma ausente; alerta `varredura_suspeita`;
- `rota_inexistente` e 404 em HTML no detalhe da candidata → não marca ausente;
- 404 num pedido da interface → não marca ausente;
- `campo_novo` → nenhum detalhe extra;
- reinício no meio → mesmo `varredura_id`, retoma pelo offset;
- latência durante a varredura → o incremental segue no prazo;
- contagem: alterar uma linha no banco de teste → uma varredura sem alerta, duas com alerta.

Exigem algo novo no portal falso: **ocorrência inserida no meio** do histórico (hoje `ocorrencia_retroativa` sempre acrescenta no fim) e, opcionalmente, **painel divergente**.

## O que muda no código

- **Coletor:** `sincronizador.ts` (estado e passos da varredura; leitura de página extraída da fase A), `repositorio.ts` (candidatas por `visto_em`, marcação e limpeza da ausência, inclusive no detalhe e na regressão), `portal.ts` (método do painel; exigir `nao_encontrado` no 404 de ausência), `config.ts` (`RECONCILIACAO_INTERVALO_S`; a releitura das não finais é constante, ligada).
- **Banco:** migração `0003` pequena, para o estado próprio da varredura (total do início, passadas, etapa) e o pedido de "reconciliar agora".
- **Portal falso:** ação de ocorrência no meio do histórico.
- **Ajustar** os testes que hoje afirmam que a removida continua no banco (`cenarios.test.ts`).

## Decisões do candidato (05/12)

O candidato aprovou as recomendações:
1. **Intervalo:** 15 min por padrão contra o real; 30 min em repouso (`MODO_COLETOR=repouso` dobra).
2. **Reler as não finais a cada varredura:** ligado (~33 requisições; única detecção de ocorrência retroativa no meio de um histórico em movimento).
3. **Ocorrência retroativa no meio do histórico de uma entrega final:** limitação documentada no README. Nenhum caso em 2.015 históricos; abrir a entrega na interface já busca o histórico atualizado. *Correção (etapa 12, revisão do README pelo Opus):* a interface só buscava o histórico quando ele estava pendente, o que uma inserção no meio não causa; desde então, abrir uma entrega pede uma releitura (uma por abertura).
4. **Botão "reconciliar agora"** na página Sincronização: incluído. A API grava um pedido (como o pedido de histórico) e o coletor começa uma varredura no próximo passo, respeitando a prioridade mais baixa. Feito **depois do commit do trabalho do Codex no front-end**, seguindo a arquitetura em camadas da interface.

Cortes já aplicados: sem `varredura_teve_erro` como cancelamento; sem a comparação total × soma do painel; só uma variável de ambiente.
