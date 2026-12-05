# Máquina de estados da entrega

**Conhecimento de domínio.** A sincronização grava o status literalmente e não usa esta máquina para validar nem para alertar (decisão do candidato: julgar se um dado faz sentido é da camada de domínio). Ela serve para entender o negócio, para os rótulos da interface e para o gerador do portal falso.

**Base:** os históricos completos de **2.015 entregas reais** (10.254 ocorrências), sincronizados em 05/12 e lidos só com consultas ao nosso banco (a base continuava crescendo: 2.016 e 10.261 num instantâneo às 14:51). Nenhuma entrega estava pendente, com formato inesperado ou sem histórico. A primeira versão se apoiava em 62 entregas das amostras, com só 4 históricos completos.

## Transições observadas

Cada seta é um par de ocorrências consecutivas no histórico, com o número de vezes e a mediana do tempo entre elas.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> aguardando_coleta: entrega_registrada
    aguardando_coleta --> coletada: coleta_realizada (1.913; ~6 h)
    aguardando_coleta --> cancelada: cancelamento (99; ~9 h)
    coletada --> em_transferencia: saida_filial (1.904; ~6 h)
    em_transferencia --> em_rota_entrega: saiu_para_entrega (1.720; ~6 h)
    em_transferencia --> ocorrencia: atraso_transferencia (90) / avaria (85)
    em_rota_entrega --> entregue: entrega_realizada (1.494 + 251 após nova tentativa)
    em_rota_entrega --> problema_na_entrega: destinatario_ausente (141) / endereco_nao_localizado (113)
    ocorrencia --> em_rota_entrega: nova_tentativa (116)
    ocorrencia --> devolvida: devolucao (59)
    problema_na_entrega --> em_rota_entrega: nova_tentativa (175)
    problema_na_entrega --> devolvida: devolucao (79)
    entregue --> [*]
    devolvida --> [*]
    cancelada --> [*]
```

`problema_na_entrega` é um nome provisório do diagrama, não um status do portal: nenhuma entrega estava parada depois de `destinatario_ausente` ou `endereco_nao_localizado` no momento da leitura, então o status que o portal dá a elas é **não observado**. Três leituras plausíveis, que a base não distingue: `ocorrencia` (como `atraso_transferencia` e `avaria`, que levam aos mesmos destinos); continuar `em_rota_entrega` (a tentativa falhou, mas a carga segue na rota; o rótulo do portal para esse status é "Saiu para entrega"); ou um status que ainda não conhecemos. O portal falso não gera esses tipos de propósito, para a hipótese não virar gabarito de teste.

As setas **saindo do status `ocorrencia`** são inferidas por composição: a base mostra a sequência de tipos (`atraso_transferencia`/`avaria` → `nova_tentativa`/`devolucao`), e o status `ocorrencia` para esses tipos vem das amostras de 04/12 (nenhuma entrega estava nesse status em 05/12).

## Tipo da última ocorrência → status

| Tipo da última ocorrência | Status | Origem |
|---|---|---|
| `entrega_registrada` | `aguardando_coleta` | observado (3 de 3) |
| `coleta_realizada` | `coletada` | observado (9 de 9) |
| `saida_filial` | `em_transferencia` | observado (9 de 9) |
| `saiu_para_entrega`, `nova_tentativa` | `em_rota_entrega` | observado (10 + 2 de 12) |
| `atraso_transferencia`, `avaria` | `ocorrencia` | observado nas amostras de 04/12 (nenhuma entrega neste status em 05/12) |
| `destinatario_ausente`, `endereco_nao_localizado` | não observado | tipos novos, vistos só no meio de históricos (hipótese: `ocorrencia`) |
| `entrega_realizada` | `entregue` | observado (1.745 de 1.745) |
| `devolucao` | `devolvida` | observado (138 de 138) |
| `cancelamento` | `cancelada` | observado (99 de 99) |

**Estados finais:** `entregue`, `devolvida`, `cancelada`. Em 2.015 históricos, **nenhuma ocorrência veio depois** de um deles (nem `nova_tentativa` depois de entregue).

## O que os dados reais confirmaram ou derrubaram

- **Sequência de tipos confirmada, status inferido:** depois de `atraso_transferencia`/`avaria` vem `nova_tentativa` (116 vezes) ou `devolucao` (59); que isso seja "`ocorrencia` voltando para `em_rota_entrega`" depende do mapeamento das amostras.
- **Confirmado:** cancelamento **só antes da coleta** (99 de 99); cancelamento depois da coleta continua nunca visto.
- **Confirmado:** depois de `nova_tentativa` vem entrega, ou um novo problema (`destinatario_ausente`, `endereco_nao_localizado`); nunca devolução direta.
- **Novo para nós:** dois tipos de ocorrência (`destinatario_ausente`, `endereco_nao_localizado`), fora da lista de tipos conhecidos. Aparecem em entregas criadas em todas as semanas desde setembro, então provavelmente sempre existiram e só não caíram nos 4 históricos das amostras. Foram gravados sem problema (enum aberto).
- **`nova_tentativa` se repete:** 246 entregas com uma, 18 com duas, 3 com três.
- **Pontualidade** das entregues: 1.606 no prazo e 139 depois da previsão (92%).

Status e tipos são enums abertos: um valor novo é gravado e exibido como veio. As hipóteses restantes estão em [`incertezas.md`](incertezas.md).
