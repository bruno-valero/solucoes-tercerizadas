# Modelo formal

O objetivo é transformar o comportamento do portal em estruturas verificáveis: uma máquina de estados, invariantes e um modelo de carga. Cada afirmação traz a sua origem:
- **observada:** vista nas respostas reais de `amostras-api/`, hoje **62 entregas distintas** cobrindo os 8 status;
- **hipótese:** plausível, ainda sem prova.

As invariantes viram verificações no coletor (alertas no log) e testes de cenário contra o portal falso.

## 1. Máquina de estados da entrega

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

**Ainda não observado** (pode existir; o coletor **alerta**, nunca rejeita):
- cancelamento depois da coleta;
- `ocorrencia` voltando para `em_rota_entrega`;
- tipos de ocorrência novos.

**Estados finais:** `entregue`, `devolvida`, `cancelada`. Que eles não mudam mais é hipótese: a equipe pode alterá-los ao vivo, e o incremental captura isso de qualquer forma.

## 2. Grafo de dependência entre rotas

O impacto de uma falha é tudo o que fica abaixo do nó que caiu. É isso que define o feedback gradual da interface.

```mermaid
flowchart LR
    estado["/conta/estado<br/>liberado · encerrado"] -.->|libera| v2
    sessao["/auth/sessao<br/>(login, limite próprio)"] -->|JWT ~3–4 min| v2
    sessao -->|cookie rc_rt 8 h| renovar["/auth/renovar<br/>(troca o cookie)"]
    renovar -->|JWT| v2
    renovar -->|cookie novo| renovar
    subgraph v2 ["/v2 (X-RC-Client obrigatório; X-RateLimit-*)"]
        lista["/v2/entregas<br/>lista: campos + ultima_ocorrencia"] -->|codigo_rastreio| detalhe["/v2/entregas/{codigo}<br/>histórico completo"]
        painel["/v2/painel/resumo<br/>contagens"]
    end
```

| Rota fora | Fica desatualizado | Continua funcionando |
|---|---|---|
| Lista | descoberta de mudanças (tudo pode estar velho) | histórico pendente via detalhe |
| Detalhe | só os históricos das entregas que mudaram | status, datas e demais campos (pela lista) |
| Painel | só a auditoria de contagens | toda a sincronização |
| Renovar | nada, se o login funcionar | login como alternativa (com limite) |
| Login e renovar | tudo, quando a sessão expira | a interface, com os últimos dados do banco |

## 3. Proveniência das informações

Quando a mesma informação chega por dois caminhos, a comparação entre eles vira uma verificação gratuita.

| Informação | Caminho 1 | Caminho 2 | Verificação |
|---|---|---|---|
| Última ocorrência | `ultima_ocorrencia` (lista) | último item de `ocorrencias` (detalhe) | o histórico guardado está atrasado? |
| Momento da última mudança | `atualizado_em` | `ocorrido_em` da última ocorrência | iguais (I4) |
| Contagem por status | `painel/resumo.por_status` | `count(*)` no nosso banco | perdemos ou sobram entregas? (I10) |
| Total | `total` da lista | soma de `por_status` do painel | coerência do próprio portal |

## 4. Invariantes

| # | Invariante | Origem | Uso |
|---|---|---|---|
| I1 | `codigo_rastreio` identifica a entrega; uma linha por código | desafio | chave do upsert |
| I2 | O status é gravado literalmente; o conjunto é aberto | desafio | enum aberto no schema |
| I3 | `ocorrencias` vem em ordem cronológica, e o último item é igual a `ultima_ocorrencia` | observada (4/4 históricos) | alerta se violada |
| I4 | `atualizado_em` é igual ao `ocorrido_em` da última ocorrência | observada (62/62) | justifica o incremental por `atualizado_em`; a reconciliação por hash cobre a exceção |
| I5 | O status é função do tipo da última ocorrência (tabela da seção 1) | observada (62/62) | alerta de anomalia; **nunca** deriva o status |
| I6 | `entregue_em` existe se e somente se o status é `entregue`, e coincide com o `ocorrido_em` de `entrega_realizada` | observada (62/62 e 10/10) | alerta |
| I7 | A primeira ocorrência é `entrega_registrada`, no horário `criado_em` | observada (4/4) | alerta; histórico truncado |
| I8 | O histórico só cresce: o novo começa com o antigo | hipótese | se violada: alerta e o portal vence |
| I9 | Os estados finais não mudam | hipótese | se violada: alerta e o portal vence |
| I10 | Contagem local por status é igual a `painel.por_status`, a menos das mudanças entre as leituras | reconciliação | alerta após 2 ciclos divergentes |
| I11 | **Base = portal:** para todo código na lista, o JSON bruto normalizado guardado é igual ao do portal | correção | critério dos testes de cenário |

## 5. Princípio de paginação

> **Paginar por offset em ordem decrescente de um campo que só cresce.**

Seja a lista ordenada de forma decrescente por uma chave `k` que só aumenta (`criado_em` não muda; `atualizado_em` só avança). Lemos as páginas 1, 2, … em sequência. Uma entrega criada ou atualizada durante a leitura recebe o maior `k` e vai para a **posição 1**, que já foi lida. Todas as outras se deslocam **uma posição para baixo**. Consequência: um item ainda não lido nunca sobe para uma página já lida. Ele só pode reaparecer numa página seguinte, e isso gera **duplicata, nunca salto**. O dedupe por código torna a duplicata inofensiva.

Saltos só ocorrem quando um item **sobe**:
- com uma remoção acima dele;
- com um empate de `k` ordenado de forma instável.

Ambos são detectados pela autoverificação (códigos distintos contra `total`) e corrigidos pela reconciliação.

### Ressalvas, provadas nos testes do portal falso (`apps/portal-falso/test/paginacao.test.ts` e `empates.test.ts`)

| Ordenação | Garantia | O que escapa e quem cobre |
|---|---|---|
| `-criado_em` (fase A, varredura) | **Total:** `criado_em` nunca muda, então nenhuma entrega existente é pulada | Remoção acima do cursor e empates instáveis → autoverificação contra `total` e reconciliação |
| `-atualizado_em` (incremental) | Nenhuma entrega **que não mudou** é pulada | Uma entrega ainda não lida que **muda durante a leitura** vai para o topo, já lido, e falta *nesta* passada. Como seu novo `atualizado_em` passa da marca, o **próximo ciclo** do incremental a pega |
| Qualquer uma | — | **Mudança retroativa:** se `atualizado_em` regride ou cai abaixo de `marca − margem`, o campo deixa de "só crescer". O incremental não a vê; a **reconciliação** (hash da lista) cobre |

O teste com `empates: "instavel"` mostrou saltos em pelo menos 3 de 5 sementes, sempre dentro de grupos empatados. É por isso que a autoverificação e a reconciliação não são opcionais.

**Contraexemplo**, que levou ao princípio: em ordem **crescente**, a entrega atualizada sai do meio e vai para o fim. Todas as seguintes **sobem** uma posição, e a primeira da próxima página é pulada sem nunca ter mudado.

## 6. Modelo de carga

Números de 04/12, 21:20:
- 1.756 entregas;
- +27 em ~2 h;
- limite de 40 por janela, com reset de 2 s;
- `por_pagina` máximo de 50.

| Grandeza | Valor | Conta |
|---|---|---|
| Entregas na demo | ~2,5–3 mil | 1.756 + ~13/h até a demo; dimensionar para o dobro |
| Fase A (lista completa) | ~36–60 páginas | `total ÷ 50` |
| Fase B (históricos) | ~1 detalhe por entrega | o histórico só existe no detalhe |
| Vazão com concorrência 1 | `1 / latência` (a medir na etapa 8; ~3–10 requisições/s se a latência for de 100–300 ms) | uma requisição por vez |
| Teto do limitador | ≤ 50% do limite lido dos cabeçalhos (hoje ≤ 10 requisições/s) | bom cliente |
| Tempo da fase A | ~10–20 s | 60 páginas a ~5 requisições/s |
| Tempo da fase B | **~6–10 min** para 1.756–3.000 entregas a ~5 requisições/s | por isso a fase B é priorizada e o detalhe é buscado sob demanda |
| Incremental em regime | 1 página a cada 5–10 s, mais ~1 detalhe por mudança | ~13 mudanças/h ⇒ carga desprezível |
| Reconciliação completa | ~36–60 páginas | a cada 15–30 min no modo demo |
