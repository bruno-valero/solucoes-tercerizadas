# Máquina de estados da entrega

**Conhecimento de domínio.** A sincronização grava o status literalmente e não usa esta máquina para validar nem para alertar (decisão do candidato: julgar se um dado faz sentido é da camada de domínio). Ela serve para entender o negócio, para os rótulos da interface e para o gerador do portal falso.

**Base:** os históricos completos de **2.015 entregas reais** (10.189 ocorrências), sincronizados em 05/12, lidos só com consultas ao nosso banco. A primeira versão se apoiava em 62 entregas das amostras.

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

`problema_na_entrega` é um nome provisório do diagrama, não um status do portal: nenhuma entrega estava parada depois de `destinatario_ausente` ou `endereco_nao_localizado` no momento da leitura, então o status que o portal dá a elas é **não observado** (hipótese: `ocorrencia`, como `atraso_transferencia` e `avaria`, porque os dois grupos levam aos mesmos destinos).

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

- **Confirmado:** `ocorrencia` volta para `em_rota_entrega` (por `nova_tentativa`); antes era hipótese.
- **Confirmado:** cancelamento **só antes da coleta** (99 de 99); cancelamento depois da coleta continua nunca visto.
- **Confirmado:** depois de `nova_tentativa` vem entrega, ou um novo problema (`destinatario_ausente`, `endereco_nao_localizado`); nunca devolução direta.
- **Novo:** dois tipos de ocorrência (`destinatario_ausente`, `endereco_nao_localizado`), ausentes das amostras e da lista de tipos conhecidos. Foram gravados sem problema (enum aberto).
- **Pontualidade** das entregues: 1.606 no prazo e 139 depois da previsão (92%).

Status e tipos são enums abertos: um valor novo é gravado e exibido como veio. As hipóteses restantes estão em [`incertezas.md`](incertezas.md).
