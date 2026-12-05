# Princípio de paginação

> **Paginar por offset em ordem decrescente de um campo que só cresce.**

Seja a lista ordenada de forma decrescente por uma chave `k` que só aumenta (`criado_em` não muda; `atualizado_em` só avança). Lemos as páginas 1, 2, … em sequência. Uma entrega criada ou atualizada durante a leitura recebe o maior `k` e vai para a **posição 1**, que já foi lida. Todas as outras se deslocam **uma posição para baixo**. Consequência: um item ainda não lido nunca sobe para uma página já lida. Ele só pode reaparecer numa página seguinte, e isso gera **duplicata, nunca salto**. O dedupe por código torna a duplicata inofensiva.

Saltos só ocorrem quando um item **sobe**:
- com uma remoção acima dele;
- com um empate de `k` ordenado de forma instável.

Ambos são detectados pela autoverificação (códigos distintos contra `total`) e corrigidos pela reconciliação.

## Ressalvas, provadas nos testes do portal falso

Testes: `apps/portal-falso/test/paginacao.test.ts` e `empates.test.ts`.

| Ordenação | Garantia | O que escapa e quem cobre |
|---|---|---|
| `-criado_em` (fase A, varredura) | **Total:** `criado_em` nunca muda, então nenhuma entrega existente é pulada | Remoção acima do cursor e empates instáveis → autoverificação contra `total` e reconciliação |
| `-atualizado_em` (incremental) | Nenhuma entrega **que não mudou** é pulada | Uma entrega ainda não lida que **muda durante a leitura** vai para o topo, já lido, e falta *nesta* passada. Como seu novo `atualizado_em` passa da marca, o **próximo ciclo** do incremental a pega |
| Qualquer uma | — | **Mudança retroativa:** se `atualizado_em` regride ou cai abaixo de `marca − margem`, o campo deixa de "só crescer". O incremental não a vê; a **reconciliação** (hash da lista) cobre |

O teste com `empates: "instavel"` mostrou saltos em pelo menos 3 de 5 sementes, sempre dentro de grupos empatados. É por isso que a autoverificação e a reconciliação não são opcionais.

## Origem

O princípio corrigiu dois erros das revisões do plano:
- **ordem crescente com offset pula itens** (achado da Rev. 2): a entrega atualizada sai do meio e vai para o fim; todas as seguintes **sobem** uma posição, e a primeira da próxima página é pulada sem nunca ter mudado;
- **o "keyset sempre na página 1" era ambíguo** e dependia de a semântica de `atualizado_desde` ser exata (achado da Rev. 3).
