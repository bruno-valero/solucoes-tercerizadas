# Máquina de estados da entrega

**Conhecimento de domínio.** A sincronização grava o status literalmente e não usa esta máquina para validar nem para alertar (decisão do candidato: julgar se um dado faz sentido é da camada de domínio). Ela serve para entender o negócio, para os rótulos da interface e para o gerador do portal falso.

O status é função do tipo da última ocorrência (observado em 62/62, nos 8 status). As transições em linha cheia foram vistas num histórico completo; as tracejadas foram deduzidas da última ocorrência de entregas da lista, sem o histórico completo.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> aguardando_coleta: entrega_registrada
    aguardando_coleta --> coletada: coleta_realizada
    aguardando_coleta --> cancelada: cancelamento
    coletada --> em_transferencia: saida_filial
    em_transferencia --> em_rota_entrega: saiu_para_entrega
    em_transferencia --> ocorrencia: atraso_transferencia / avaria
    em_rota_entrega --> entregue: entrega_realizada
    em_rota_entrega --> em_rota_entrega: nova_tentativa
    ocorrencia --> devolvida: devolucao
    entregue --> [*]
    devolvida --> [*]
    cancelada --> [*]
```

| Tipo da última ocorrência | Status | Origem |
|---|---|---|
| `entrega_registrada` | `aguardando_coleta` | observado |
| `coleta_realizada` | `coletada` | observado |
| `saida_filial` | `em_transferencia` | observado |
| `saiu_para_entrega`, `nova_tentativa` | `em_rota_entrega` | observado |
| `atraso_transferencia`, `avaria` | `ocorrencia` | observado |
| `entrega_realizada` | `entregue` | observado |
| `devolucao` | `devolvida` | observado |
| `cancelamento` | `cancelada` | observado |

**Estados finais:** `entregue`, `devolvida`, `cancelada`.

Transições ainda não vistas (cancelamento depois da coleta, `ocorrencia` voltando para `em_rota_entrega`, tipos e status novos) e a imutabilidade dos estados finais são hipóteses, tratadas em [`incertezas.md`](incertezas.md). Status e tipos são enums abertos: um valor novo é gravado e exibido como veio.
