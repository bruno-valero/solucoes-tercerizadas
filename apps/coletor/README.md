# Coletor

**Sumário:** [Rodar](#rodar) · [Mapa dos módulos](#mapa-dos-módulos-src) · [Modos](#modos-estado_coletormodo) · [Sincronização](#sincronização) · [Reconciliação](#reconciliação-etapa-9) · [Limitador](#limitador) · [Reação a cada resposta](#reação-a-cada-resposta) · [Testes](#testes)

Sincroniza as entregas do portal RotaCerta para o Postgres: guardas, cliente HTTP, limitador, sessão e conta (6a); gravação, carga inicial, fila de detalhes e incremental (6b); testes de cenário (etapa 7); reconciliação (etapa 9, [`docs/plans/09-reconciliacao.md`](../../docs/plans/09-reconciliacao.md)). As decisões e os motivos estão em [`docs/plano/sincronizacao.md`](../../docs/plano/sincronizacao.md); o que se sabe do portal, em [`docs/plano/portal.md`](../../docs/plano/portal.md).

## Rodar

```bash
node packages/banco/src/migrar.ts                       # com DATABASE_URL
PORTAL_URL=http://127.0.0.1:4010 RC_LOGIN=demo RC_SENHA=demo123 \
DATABASE_URL=postgres://... node apps/coletor/src/principal.ts
```

Variáveis em [`src/config.ts`](src/config.ts): `PORTAL_URL`, `RC_LOGIN`, `RC_SENHA` (só `trim`, igual para checar e enviar), `DATABASE_URL`, `TIMEOUT_MS` (15000), `TIMEOUT_AUTH_MS` (30000), `LOGINS_POR_HORA` (5), `RECONCILIACAO_INTERVALO_S` (900; `MODO_COLETOR=repouso` dobra). No Compose, `stop_grace_period: 40s` cobre uma renovação em andamento.

## Mapa dos módulos (`src/`)

| Módulo | Papel |
|---|---|
| `sincronizador.ts` | Escalonador serial e o trabalho: fase A, fila de detalhes (fase B), incremental, reconciliação, logs |
| `repositorio.ts` | Upsert da lista, gravação do detalhe (histórico por inteiro, em ordem cronológica), ausência, alertas de fidelidade |
| `contagem.ts` | Conferência da contagem por status com o painel (I10): funções puras |
| `politica-incremental.ts` | Intervalo do próximo ciclo do incremental (função pura, testada sozinha) |
| `mudanca.ts` | Detecção de mudança técnica no portal (sinais estruturais, persistência, alertas) |
| `fila.ts` | `fila_detalhes`: dedupe, LEAST, versão, backoff por item, `esgotada` |
| `principal.ts` | Ponto de entrada: config, banco, sinais (encerramento gracioso), reinicia o laço se a partida falhar |
| `coletor.ts` | Laço: configuração → lock → identidade → sessão → conta → ciclo; decide o modo diante de cada erro |
| `guardas.ts` | Advisory lock `727_002` numa conexão dedicada (pool de 1); identidade do portal (URL e login) |
| `http.ts` | Cliente de baixo nível: cabeçalhos, timeout, retentativas, 429, 503 em HTML, JSON truncado, cookie `rc_rt` |
| `limitador.ts` | Uma requisição por vez, com intervalo mínimo entre elas ajustado pelos cabeçalhos; pausa global |
| `sessao.ts` | Login, renovação (cookie regravado a cada troca), renovação proativa, orçamento, espaçamento e bloqueio de login |
| `portal.ts` | Rotas autenticadas: 401 → renova e repete uma vez; 403 → conta; validação Zod; `/conta/estado` |
| `estado.ts` | `estado_coletor.modo`/`motivo_modo`, a conta (campos conhecidos, sem `envio_link`) e os alertas |
| `telemetria.ts` | `saude_rotas` (ok/lenta/limitada/falhando) e `estado_coletor.contadores` |
| `erros.ts` | `ErroPortal`, `ErroConta`, `ErroLoginBloqueado`, `ErroCredenciais`, `ErroIdentidade`, `ErroEncerrando` |
| `log.ts` | Uma linha por evento: `data hora [componente] mensagem`; redige segredos por precaução |
| `tempo.ts` | `dormir` interrompível, backoff com jitter, formatação de durações |

## Modos (`estado_coletor.modo`)

| Modo | Quando | Requisições |
|---|---|---|
| `iniciando` | partida, guardas aprovadas | sessão e conta |
| `carga` | conta liberada, fase A em andamento | lista por `-criado_em`, incremental e detalhes urgentes |
| `operando` | fase A concluída | incremental, fila de detalhes; `/conta/estado` a cada 60 s |
| `espera` | `liberado=false`, `encerrado=true`, login recusado pela conta, login adiado | `/conta/estado` a cada 60 s com a sessão existente; login só fora do adiamento |
| `parado` | credenciais vazias ou recusadas, `PORTAL_URL` inválida, base de outro portal | nenhuma; processo vivo, **sem o lock**, motivo no banco e no log |

O processo nunca sai por causa do portal: sair faria o Compose reiniciá-lo em laço, gastando logins. A configuração é checada antes do lock, e o modo `parado` solta o lock: um coletor mal configurado nunca bloqueia o correto.

## Sincronização

O escalonador faz uma unidade de trabalho por vez (concorrência 1): a ordem de aplicação depende de ser serial. Prioridades: detalhe pedido pela interface (fila 0) > ciclo do incremental > detalhes de mudanças (fila 1) > próxima página da fase A > demais detalhes (fila 2–4) > varredura de reconciliação.

**Ritmo do incremental** (política `proximoIntervalo`, em `politica-incremental.ts`). A espera começa no fim do ciclo anterior. São ~30 s sem interface ativa e ~10 s se `atividade_interface.ativa_em` tem menos de 30 s ou houve mudança nos últimos 2 min. O mínimo é 10 s, com jitter só para cima (até +20%). `MODO_COLETOR=repouso` dobra o intervalo. A interface que abre durante a espera pode antecipar o ciclo. As variáveis de configuração estão em [`src/config.ts`](src/config.ts).

**Mudança técnica no portal** (`mudanca.ts`): `400 cliente_nao_suportado`, `404 {"detail": "Not Found"}` numa rota de dados que já respondeu, 200 sem `itens`/`total`, ou a maioria dos itens de uma página com o mesmo campo fora do contrato. Três sinais seguidos em ≥ 1 min, com outra rota saudável (exceto `cliente_nao_suportado`), abrem o alerta `mudanca_no_portal:<rota>` e um log explícito; a rota voltando ao normal o resolve. `Deprecation`/`Sunset` → `portal_descontinuacao`. Indisponibilidade (rede, timeout, 5xx, 503, 429) nunca é sinal. Prefixo dos dados e `X-RC-Client` vêm de `PORTAL_PREFIXO_DADOS` (`/v2`) e `PORTAL_CLIENTE` e aparecem no log de partida.

- **Fase A** usa `ordenar=-criado_em`, o `por_pagina` devolvido e `visto_varredura` em cada entrega. A autoverificação compara os códigos distintos com o `total` e pode fazer até três passadas complementares. A contagem de passadas e o offset sobrevivem ao reinício. A conferência com o painel fica na reconciliação da etapa 9.
- **Fila (fase B).** Históricos de não finais têm prioridade 2 e os de finais, 3, com os mais recentes primeiro; a reconciliação usa a 4. Só o 404 `{"erro":"nao_encontrado"}` é entrega inexistente (404 em HTML ou sem corpo é falha comum). Falha do portal adia sem gastar tentativa do item. Exceção: um detalhe que dá **5xx** três vezes seguidas **enquanto outros detalhes respondem** conta uma tentativa daquela entrega (timeout e rede nunca: a lentidão pode pegar só os históricos grandes); a prova é só a rota de detalhe, então com ela fora (mesmo com a lista respondendo) nada conta, e um item sozinho na fila segue como antes (adiado). Um erro de dado do Postgres (classes 22 e 23, como um caractere nulo) também é falha do item, com o alerta `gravacao_recusada` (`gravacao_detalhe:<código>`; na lista, `gravacao_lista:<código>`, e o item da página é pulado); a gravação seguinte bem-sucedida o resolve. Após seis falhas do item, a versão fica `esgotada`; a reconciliação devolve à fila até 20 esgotadas cuja última espera (o backoff da última falha, até 10 min) terminou há mais de 15 min, com uma tentativa só. Um detalhe que volta **pendente** (não confirma o que a lista anuncia) também conta tentativa, com espera de 5 s, 10 s, 20 s...: o atraso passageiro se resolve na primeira, e a pendência persistente esgota em ~2,5 min em vez de repetir para sempre e segurar a carga e a reconciliação. Toda tentativa confere a versão antes de alterar a fila.
- **Incremental:** `ordenar=-atualizado_em&atualizado_desde=marca − margem` (`MARGEM_INCREMENTAL_S`, padrão 300); a marca começa no relógio do portal no início da carga e avança para o maior `atualizado_em` visto, **limitada pelo `Date` do portal**.
- **Gravação:** o bruto vem da lista; `sincronizado_em` só anda com mudança visível; regressão de `atualizado_em` é confirmada pelo detalhe antes de aplicar (o portal vence, com alerta).
- **Ordem do histórico (é nossa, não do portal):** guardado sempre por `ocorrido_em`, desempate estável pela ordem recebida (uma sequência inteira decrescente é desinvertida antes). Fora de ordem é só log (`histórico recebido fora da ordem cronológica`) e o contador `historicos_reordenados`, e só quando o histórico gravado mudou; nunca alerta. `historico_inicio` (I7) continua; `historico_reescrito` (I8) só quando um evento guardado **sumiu**; inserção no meio não é reescrita. O histórico fica pendente se a `ultima_ocorrencia` da lista **não está** nele (estar presente basta: uma retroativa anunciada como última fica antes, em ordem). Na partida, os alertas da regra antiga são resolvidos.

## Reconciliação (etapa 9)

Pega o que o incremental não vê: campo corrigido sem ocorrência, ocorrência retroativa (no fim ou no meio do histórico), entrega removida e contagem diferente do painel. Começa depois da carga inicial (fila 2–3 vazia), a cada `RECONCILIACAO_INTERVALO_S` desde o fim da anterior ou quando `atividade_interface.reconciliar_pedido_em` é gravado (pela interface ou por um 404 do detalhe). Ao começar, devolve à fila os esgotados antigos (ver Fila). Custo: páginas da lista + não finais + 1 painel (~75 requisições contra o real).

1. **Leitura** (`varredura_etapa = 'lendo'`): a lista inteira por `-criado_em`, com estado próprio (`varredura_offset`, `varredura_total_inicial`, passadas; nunca mexe em `marca_incremental`). Página que falha é relida no mesmo offset, também depois de reinício. Completa = autoverificação (até 3 passadas complementares). Hash diferente com histórico pendente → detalhe (prioridade 4, sem reabrir `esgotada`); sem pendência, a lista já corrige.
2. **Candidatas** (`'candidatas'`): relê o detalhe de todas as não finais. Só se a leitura foi completa, candidatas = não ausentes com `visto_em` < início (relógio do banco). Trava: lista com `total` 0 ou candidatas > 5% da base → nenhuma marcada, alerta `varredura_suspeita`. Detalhe 404 `nao_encontrado` de uma candidata → `ausente_no_portal`, alerta `ausente:<código>`. Decide pelo estado, nunca pelo motivo do item; o 404 de quem não é candidata não marca nada, mas antecipa a próxima varredura (se nenhuma estiver em curso ou pedida, e a última tiver terminado há mais de 5 min; cada código, no máximo uma vez por hora). Qualquer leitura que devolva a entrega (lista ou detalhe 200) limpa a marca.
3. **Painel** (`'painel'`), logo depois de um ciclo do incremental: `por_status` de `/painel/resumo` contra a contagem das não ausentes. `contagem_divergente` só com a mesma divergência em 2 varreduras seguidas; a igualdade resolve, e uma divergência diferente também (reabre se a nova se repetir). Painel com falha: uma tentativa só, e a varredura conclui com `painel_confere = null`.

Ao concluir, grava `ultima_reconciliacao_em` e `ultima_reconciliacao_resumo` (`entregas`, `divergencias`, `candidatas`, `ausentes_marcadas`, `painel_confere`, `duracao_s`). Mais de 30 min sem concluir: descartada, sem marcar nada (com candidatas a ausente, a releitura das não finais conta nesse prazo, porque a etapa de candidatas só anda com a fila 2–4 vazia: ~900 não finais no ritmo do real; hoje ~33); a próxima espera o intervalo a partir do descarte (`varredura_descartada_em`, migração 0004, que também guarda `varredura_completa` para a retomada). **Limitação:** as finais não são relidas, então uma ocorrência inserida no meio do histórico de uma entrega final só aparece quando alguém a abre na interface (nenhum caso em 2.015 históricos reais).

## Limitador

Uma requisição por vez, com um **intervalo mínimo entre requisições ajustado pelos cabeçalhos**: `intervalo = janela ÷ (50% × X-RateLimit-Limit)`, com a janela estimada pelo maior `X-RateLimit-Reset` recente (teto de 60 s), e nunca mais que 10 req/s. No portal real, o `Reset` é o tempo até a cota encher e cresce com o uso ([`portal.md`](../../docs/plano/portal.md#limite-de-requisições)): o ritmo cai até igualar a recomposição da cota (~0,67 req/s), com metade dela guardada. Antes do primeiro cabeçalho, 2 req/s. Com `Remaining` ≤ 10% do limite, pausa até o `Reset`. Um 429 pausa todas as requisições, e a pausa é aplicada antes de a próxima sair.

## Reação a cada resposta

| Rota | Resposta | Ação |
|---|---|---|
| qualquer | 429 | Espera `Retry-After` (teto 1 h), senão `X-RateLimit-Reset`, senão backoff exponencial; pausa global (exceto login) |
| qualquer | 5xx, rede, timeout, JSON truncado, 503 HTML | Até 4 tentativas com backoff (base 1 s, teto 30 s), ou o `Retry-After` do 5xx (teto 1 h, pausa global); depois o laço tenta de novo (2 s a 60 s) |
| autenticada | 401 | Esquece o token usado, renova (ou faz login) e repete uma vez |
| autenticada | 403 | Modo de espera (conta) |
| renovar | 200 | Token e cookie novos gravados; sem `Set-Cookie`: aviso e alerta |
| renovar | 401, ou código `sessao_invalida`/`token_*` | Sessão perdida: limpa e faz login |
| renovar | 403 | Modo de espera; cookie mantido |
| renovar | outro (400, 404, 3xx, 409...) | `ErroPortal` com backoff; cookie mantido, sem login |
| login | 200 | Sessão gravada; espaçamento zerado; identidade gravada no primeiro acesso; sem `Set-Cookie`: aviso e alerta |
| login | código `limite_excedido` (qualquer status) ou 429 | Bloqueio: `Retry-After` (segundos ou data HTTP), senão 5 min × 2ⁿ (teto 60 min), persistido |
| login | código `acesso_expirado`/`conta_nao_ativada`, ou 403 com código | Espera; próximo login após 90 s × 2ⁿ (teto 60 min), persistido |
| login | código `credenciais_invalidas` | `parado` (só uma correção humana resolve) |
| login | sem resposta da aplicação (rede, timeout, 5xx, HTML), 401 sem código, outro | `ErroPortal`; não gasta orçamento; espaçamento |

O login é classificado pelo **código** antes do status (o status do real é hipótese). Antes de cada login, `login_bloqueado_ate` recebe um **espaçamento mínimo** (60 s × 2^falhas seguidas, teto 15 min, zerado no sucesso), para que nem retentativas nem reinícios façam rajada. O orçamento (5 por hora) conta só tentativas que a aplicação respondeu em JSON.

## Testes

`apps/coletor/test/` roda contra o portal falso in-process (`cenarios.test.ts`: etapa 7, critério I11; `reconciliacao*.test.ts`: etapa 9), um servidor mínimo (`servidorStub`, para respostas que o falso não produz) e um Postgres de teste (`DATABASE_URL_TESTE`; cada teste ganha um banco próprio, cópia de um modelo migrado). Sem a variável, os testes com banco são pulados. Integração do schema: `packages/banco/test/`.

```bash
docker run -d --name rc-coletor-pg -p 127.0.0.1:5546:5432 -e POSTGRES_USER=rotacerta \
  -e POSTGRES_PASSWORD=rotacerta -e POSTGRES_DB=rotacerta postgres:17
DATABASE_URL_TESTE=postgres://rotacerta:rotacerta@127.0.0.1:5546/rotacerta \
  node --test "apps/*/test/**/*.test.ts" "packages/*/test/**/*.test.ts"
```
