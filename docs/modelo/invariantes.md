# Invariantes

Os números (I1–I11) são estáveis: o código e os testes do portal falso se referem a eles.

## Dois grupos (decisão do candidato)

A sincronização é **infraestrutura**: o banco é a cópia do portal e grava o que o portal manda. Julgar se um dado faz sentido é **regra de negócio**, de uma camada de domínio. Por isso as invariantes se dividem em:
- **S, sincronização:** respondem "a nossa cópia está igual ao portal?". Viram verificações no coletor (alerta, histórico pendente, nova busca) e critério dos testes de cenário;
- **D, domínio:** respondem "o que o portal mandou faz sentido?". **A sincronização não as usa nem alerta sobre elas.** Ficam como conhecimento do negócio e, se houver tempo, viram uma análise de domínio separada que só lê o banco (extra).

| # | Invariante | Grupo | Origem | Uso |
|---|---|---|---|---|
| I1 | `codigo_rastreio` identifica a entrega; uma linha por código | S | desafio | chave do upsert |
| I2 | O status é gravado literalmente; o conjunto é aberto | S | desafio | enum aberto no schema |
| I3 | `ocorrencias` vem em ordem cronológica, e o último item é igual a `ultima_ocorrencia` | S | observada (4/4 históricos) | `ultima_ocorrencia` diferente da guardada → histórico pendente |
| I4 | `atualizado_em` é igual ao `ocorrido_em` da última ocorrência | S | observada (62/62) | justifica o incremental por `atualizado_em`; a reconciliação por hash cobre a exceção |
| I5 | O status é função do tipo da última ocorrência ([`estados.md`](estados.md)) | D | observada (62/62) | nenhum na sincronização; o status **nunca** é derivado |
| I6 | `entregue_em` existe se e somente se o status é `entregue`, e coincide com o `ocorrido_em` de `entrega_realizada` | D | observada (62/62 e 10/10) | nenhum na sincronização |
| I7 | A primeira ocorrência é `entrega_registrada`, no horário `criado_em` | S | observada (4/4) | se violada, o histórico pode estar truncado: alerta |
| I8 | O histórico só cresce: o novo começa com o antigo | S | hipótese | se violada: grava (o portal vence) e alerta |
| I9 | Os estados finais não mudam | D | hipótese | nenhum na sincronização: o incremental pega qualquer mudança |
| I10 | Contagem local por status é igual a `painel.por_status`, a menos das mudanças entre as leituras | S | reconciliação | alerta após 2 ciclos divergentes |
| I11 | **Base = portal:** para todo código na lista, os campos do contrato guardados são iguais aos do portal | S | correção | critério dos testes de cenário |

Valor estranho num formato válido (ex.: frete negativo) também é assunto de domínio: a sincronização o grava como veio. Quebra de **formato** (tipo errado, data fora do padrão) é tratada na sincronização como `formato_inesperado` (ver [`../plano/dados.md`](../plano/dados.md)).

## Fatos verificados nas amostras

62 entregas distintas, cobrindo os 8 status (amostras iniciais + lote de validação):
- I4, I5 e I6 em 62/62; tipo novo visto na validação: `nova_tentativa` → `em_rota_entrega`;
- I3 e I7 nos 4 históricos completos amostrados;
- 78 × 77 canceladas entre a lista e o painel: capturas com 15 min de intervalo, não inconsistência.

Histórico: a primeira versão do plano dizia "20/20" contando repetições (eram 16 entregas, 5 dos 8 status). O erro foi achado na revisão Rev. 3 (ver `docs/jornada.md`).

**Ressalvas** (tratadas em [`incertezas.md`](incertezas.md)):
- a amostra é pequena e enviesada (só 4 históricos completos);
- `atualizado_em` é um **horário de negócio** (o da ocorrência), não o horário em que o portal gravou o dado: uma ocorrência com data retroativa pode ter `atualizado_em` anterior a mudanças já vistas;
- nada garante que uma alteração sem ocorrência avance `atualizado_em`.
