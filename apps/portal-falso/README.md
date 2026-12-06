# Portal falso

Réplica local da API do portal RotaCerta (`/api/_/...`), do front-end (`bundle/`) e de um painel de controle (`/_controle/...`) para testar o coletor sem tocar o portal real e para provocar falhas na demo.

```bash
node apps/portal-falso/src/principal.ts      # porta 4010, login demo / demo123
node --test "apps/portal-falso/test/**/*.test.ts"
```

As variáveis de ambiente e os padrões estão no cabeçalho de `src/principal.ts`; as rotas de controle e as falhas, no de `src/controle.ts`.

## Convenção: observado x hipótese

- **Observado** = visto numa resposta real (`amostras-api/`, `amostras-api/validacao/README.md`) ou no relato da sincronização real de 05/12.
- **Hipótese** = suposição (texto do bundle, inferência ou invenção). Aparece como `HIPÓTESE` no código e abaixo.

## Fidelidade ao portal real

| Comportamento | Situação |
|---|---|
| `X-RC-Client: portal-web/3.4.1` obrigatório; outro valor dá `400 cliente_nao_suportado` ("Cliente não suportado."), até no login | observado |
| Rota inexistente (ex.: `/v1/entregas`, `/v3/entregas`): `404 {"detail": "Not Found"}`, **sem** `X-RateLimit-*` e sem o envelope `{"erro","mensagem"}`; não gasta o limite | observado (sonda de versões) |
| Detalhe de código inexistente: `404 {"erro":"nao_encontrado","mensagem":"Entrega não encontrada."}`, com `X-RateLimit-*` | observado |
| `500 {"erro":"erro_interno",...}` intermitente, na lista e no detalhe, com `X-RateLimit-*` | observado |
| `503 {"erro":"servico_indisponivel",...}` em JSON, na lista e no detalhe, intermitente (16% das requisições num período), curado por retentativa | observado (só o código; o texto da mensagem é hipótese) |
| 503 em HTML de manutenção | hipótese (inferido do bundle) |
| `X-RateLimit-Limit` sempre 40; o `X-RateLimit-Reset` variou de ~2 s a ~13 s no mesmo dia. A sonda de 06/12 mostrou o motivo: ele é o tempo até a cota encher e cresce ~1,5 s por pedido usado ([`portal.md`](../../docs/plano/portal.md#limite-de-requisições)). **O falso não reproduz isso:** imita com uma janela fixa de duração variável, que basta para testar `Reset`, `Retry-After` e 429, mas não a recomposição gradual | observado; aproximação no falso |
| 429 (`limite_requisicoes`, `limite_excedido`) e `Retry-After` | hipótese (nunca recebido) |
| Cabeçalhos `Deprecation` e `Sunset` | hipótese (nunca vistos) |
| Estados `encerrado`/`liberado` sobre `/v2` | hipótese |

## Falhas injetáveis

Programático (`portal.controle.falhas.ativar(nome, opcoes)`) ou HTTP (`POST /_controle/falhas/{nome}`, `DELETE` para desligar). Todas aceitam `alvo` (`todas`, `v2`, `auth` ou uma rota: `login`, `renovar`, `sair`, `conta`, `painel`, `lista`, `detalhe`, `envio`), `requisicoes` (vale por N requisições), `duracaoMs` e `probabilidade`.

| Falha | Efeito |
|---|---|
| `erro_429` | 429 forçado |
| `manutencao_503` | 503 em HTML, antes de qualquer verificação |
| `servico_indisponivel_503` | 503 JSON `{"erro":"servico_indisponivel","mensagem":...}`, com `X-RateLimit-*`. Probabilidade padrão 1; `probabilidade: 0.16` imita o padrão observado |
| `erro_500` | 500 `erro_interno` (probabilidade padrão 0,5); com `codigo`, só o detalhe dessa entrega |
| `rota_inexistente` | a rota alvo responde o 404 `{"detail":"Not Found"}` sem `X-RateLimit-*` e antes da autenticação (simula a remoção de uma versão) |
| `cliente_nao_suportado` | toda requisição afetada responde `400 cliente_nao_suportado`, mesmo com o `X-RC-Client` certo (simula a exigência de outro cliente) |
| `envelope_sem_itens` | a lista responde 200 sem `itens` e sem `total` (mantém `pagina`, `por_pagina`, `total_paginas`) |
| `descontinuacao` | as respostas da rota alvo ganham `Deprecation` e `Sunset` e seguem funcionando. Opções `deprecation` (padrão `true`) e `sunset` (padrão `Thu, 31 Dec 2026 23:59:59 GMT`) |
| `painel_divergente` | `/v2/painel/resumo` soma `delta` (padrão 1) à contagem de `status` (padrão `entregue`) em `por_status`; lista e detalhe não mudam (testa a conferência I10 da reconciliação) |
| `json_truncado`, `latencia`, `campo_novo` | corpo cortado, atraso e campo novo nas entregas |

Mudanças nos dados (`POST /_controle/dados/{acao}`, desfeitas com `/_controle/dados/desfazer`): `status_novo`, `remover_entrega`, `ocorrencia_retroativa`, `ocorrencia_futura`, `atraso_visibilidade`, `mudanca_silenciosa`, `criar_entrega` e `ocorrencia_no_meio` (insere uma ocorrência entre duas existentes, por padrão entre a penúltima e a última, sem mudar a última nem `atualizado_em`: a lista fica igual e só a releitura do detalhe a vê; opções `codigo`, `tipo`, `apos`).

## Janela de limite variável

Desligada por padrão (janela fixa de `limiteRequisicoes.janelaMs`, 2 s). Para imitar o que se viu no real, o limite fica em 40 e a duração da janela é sorteada (uniforme, com a semente) entre `minMs` e `maxMs` e muda a cada `mudaACadaMs`. A janela já aberta termina como começou, então `X-RateLimit-Reset`, `Retry-After` e o 429 seguem coerentes.

- Opção: `criarPortalFalso({ janelaVariavel: { minMs: 2000, maxMs: 13000, mudaACadaMs: 600000 } })`
- Ambiente: `JANELA_MIN_MS`, `JANELA_MAX_MS`, `JANELA_MUDA_S` (padrão 600)
- Em execução: `POST /_controle/configuracao {"janelaVariavel": {...}}`; `null` desliga. `GET /_controle/estado` mostra `janelaVariavel` e `janelaAtualMs`.

HIPÓTESE: o ritmo da mudança e o sorteio uniforme; só se observou o intervalo de ~2 s a ~13 s.
