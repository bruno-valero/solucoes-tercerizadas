# Invariantes

Os números (I1–I11) são estáveis: o código e os testes do portal falso se referem a eles.

## Dois grupos (decisão do candidato)

Em relação ao negócio logístico, a sincronização é **infraestrutura**: o banco é a cópia do portal e grava o que o portal manda (neste app ela é o subdomínio core; ver a decisão C1 em [`../dominio.md`](../dominio.md)). Julgar se um dado faz sentido é **regra de negócio**, de uma camada de domínio. Por isso as invariantes se dividem em:
- **S, sincronização:** respondem "a nossa cópia está igual ao portal?". Viram verificações no coletor (alerta, histórico pendente, nova busca) e critério dos testes de cenário;
- **D, domínio:** respondem "o que o portal mandou faz sentido?". **A sincronização não as usa nem alerta sobre elas.** Ficam como conhecimento do negócio e, se houver tempo, viram uma análise de domínio separada que só lê o banco (extra).

| # | Invariante | Grupo | Origem | Uso |
|---|---|---|---|---|
| I1 | `codigo_rastreio` identifica a entrega; uma linha por código | S | desafio | chave do upsert |
| I2 | O status é gravado literalmente; o conjunto é aberto | S | desafio | enum aberto no schema |
| I3 | O último item do histórico (depois de ordenado por `ocorrido_em`) é igual a `ultima_ocorrencia`; a ordem **recebida** não é exigida: o coletor ordena sempre | S | observada em 2.015/2.015 (05/12); depois o portal mandou 33 históricos em ordem decrescente | `ultima_ocorrencia` da lista ausente do histórico guardado → histórico pendente (presença, não posição: uma retroativa anunciada como última, já guardada, não deixa pendente; decisão da etapa 9, jornada 30); ordem recebida fora da cronológica → só log e contador `historicos_reordenados` (decisão do candidato) |
| I4 | `atualizado_em` é igual ao `ocorrido_em` da última ocorrência | S | observada (2.015/2.015) | justifica o incremental por `atualizado_em`; a reconciliação por hash cobre a exceção |
| I5 | O status é função do tipo da última ocorrência ([`estados.md`](estados.md)) | D | observada nos 7 status presentes em 05/12 (todas as 2.015; `ocorrencia` só nas amostras) | nenhum na sincronização; o status **nunca** é derivado |
| I6 | `entregue_em` existe se e somente se o status é `entregue`, e coincide com o `ocorrido_em` de `entrega_realizada` | D | observada (2.015/2.015 e 1.745/1.745) | nenhum na sincronização |
| I7 | A primeira ocorrência é `entrega_registrada`, no horário `criado_em` | S | observada (2.015/2.015) | se violada, o histórico pode estar truncado: alerta |
| I8 | Nada do que estava no histórico some: todo evento guardado (pelos 4 campos) continua no histórico novo; inserções, inclusive no meio, são permitidas | S | hipótese (redefinida em 05/12: antes era "o novo começa com o antigo") | se violada: grava (o portal vence) e alerta `historico_reescrito` |
| I9 | Os estados finais não mudam | D | observada nos históricos (nenhuma ocorrência depois de um estado final em 2.015); mudança ao vivo continua hipótese | nenhum na sincronização: o incremental pega qualquer mudança |
| I10 | Contagem local por status é igual a `painel.por_status`, a menos das mudanças entre as leituras | S | reconciliação | alerta após 2 ciclos divergentes |
| I11 | **Base = portal:** para todo código na lista, os campos do contrato guardados são iguais aos do portal | S | correção | critério dos testes de cenário |

Valor estranho num formato válido (ex.: frete negativo) também é assunto de domínio: a sincronização o grava como veio. Quebra de **formato** (tipo errado, data fora do padrão) é tratada na sincronização como `formato_inesperado` (ver [`../plano/dados.md`](../plano/dados.md)).

## Fatos verificados

**Na base real** (05/12: 2.015 entregas e 10.254 ocorrências sincronizadas, lidas por consultas ao nosso banco; detalhes em [`estados.md`](estados.md)):
- **histórico completo e sem duplicatas** (o requisito do desafio), num instantâneo às 14:51 com 2.016 entregas: nenhuma lacuna na sequência (`seq` de 0 a n−1: a posição no histórico do portal, ou a posição cronológica quando o coletor inverte um histórico decrescente), nenhuma ocorrência repetida, nenhum campo nulo, nenhuma entrega sem histórico, pendente ou com formato inesperado;
- I3, I4, I6 e I7 em 2.015/2.015 (entregue_em em 1.745/1.745); nenhum histórico fora de ordem nem com empate interno;
- I5 em todos os status presentes; os tipos novos `destinatario_ausente` e `endereco_nao_localizado` nunca estavam como última ocorrência, então o status deles é não observado;
- empates entre entregas: 2 pares com o mesmo `atualizado_em` e 2 pares com o mesmo `criado_em` (os empates existem, raros; ver [`paginacao.md`](paginacao.md));
- nenhuma data no futuro;
- campo novo `canal_venda` em todas as entregas (ausente das listas salvas em 04/12, com dezenas de entregas cada): o portal evoluiu e a réplica o guardou só no bruto, sem mudar o hash; nenhuma chave nova dentro de `destinatario`, `origem`, `ultima_ocorrencia` ou das ocorrências;
- I10 medida em 06/12 (etapa 9): a contagem por status das 2.198 entregas conferiu com o painel do portal em 2 varreduras seguidas.

**Nas amostras de 04/12** (62 entregas distintas, 8 status): I4, I5 e I6 em 62/62; `nova_tentativa` → `em_rota_entrega`; 78 × 77 canceladas entre a lista e o painel por capturas com 15 min de intervalo. A primeira versão do plano dizia "20/20" contando repetições (eram 16 entregas, 5 dos 8 status); o erro foi achado na revisão Rev. 3 (ver `docs/jornada.md`).

**Ressalvas** (tratadas em [`incertezas.md`](incertezas.md)):
- `atualizado_em` é um **horário de negócio** (o da ocorrência), não o horário em que o portal gravou o dado: uma ocorrência com data retroativa pode ter `atualizado_em` anterior a mudanças já vistas;
- nada garante que uma alteração sem ocorrência avance `atualizado_em`.
