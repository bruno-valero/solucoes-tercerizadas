# Rotas do portal: dependência e proveniência

## Grafo de dependência

O impacto de uma falha é tudo o que fica abaixo do nó que caiu. É isso que define o feedback gradual da interface (tabela `saude_rotas`).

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

## Proveniência

Quando a mesma informação chega por dois caminhos, a comparação entre eles vira uma verificação gratuita da sincronização.

| Informação | Caminho 1 | Caminho 2 | Verificação |
|---|---|---|---|
| Última ocorrência | `ultima_ocorrencia` (lista) | último item de `ocorrencias` (detalhe) | o histórico guardado está atrasado? (I3) |
| Momento da última mudança | `atualizado_em` | `ocorrido_em` da última ocorrência | iguais (I4) |
| Contagem por status | `painel/resumo.por_status` | `count(*)` no nosso banco | perdemos ou sobram entregas? (I10) |
| Total | `total` da lista | soma de `por_status` do painel | coerência do próprio portal |
