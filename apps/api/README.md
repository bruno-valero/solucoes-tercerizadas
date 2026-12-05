# API (`apps/api`)

Fastify que **lê o banco próprio** (o coletor é o único escritor) e serve a interface (`apps/web/dist`). Plano: [`docs/plano/interface.md`](../../docs/plano/interface.md) e [`arquitetura.md`](../../docs/plano/arquitetura.md). Schemas das respostas: [`packages/contratos/src/api.ts`](../../packages/contratos/src/api.ts), compartilhados com a interface. Toda resposta é validada contra o schema antes de sair.

## Rodar

```bash
DATABASE_URL=postgres://... PORTA_API=3002 node apps/api/src/principal.ts   # ou: pnpm --filter @rotacerta/api dev
```

`PORTA_API` (padrão 3000) e `HOST_API` (padrão `127.0.0.1`; o Compose usa `0.0.0.0`). Funciona com o banco vazio e com o coletor em qualquer modo.

## Endpoints

| Método e rota | O que devolve |
|---|---|
| `GET /api/entregas` | `itens`, `pagina`, `por_pagina`, `total`, `total_paginas`, `atualizado_ate` (maior `sincronizado_em`, para a interface saber se algo mudou). Lista, total e marca saem da mesma fotografia do banco (transação `repeatable read` somente leitura) |
| `GET /api/entregas/:codigo` | Todos os campos, avisos (`historico_pendente`, `formato_inesperado` + `campos_invalidos`, `ausente_no_portal`), histórico completo por `seq`, alertas abertos da entrega e o `fila` dela (prioridade, estado, tentativas, `proxima_tentativa_em`). 404 se não existe |
| `POST /api/entregas/:codigo/atualizar` | **Uma das duas escritas.** Pede o detalhe com prioridade 0 na `fila_detalhes`. Veja "Pedido de atualização" abaixo. 404 se o código não existe; 403 com `Sec-Fetch-Site: cross-site`; 415 sem `Content-Type: application/json` |
| `POST /api/reconciliar` | **A outra escrita.** Grava `atividade_interface.reconciliar_pedido_em = now()` (o coletor começa uma varredura de reconciliação no próximo passo). Resposta: `{ registrado, reconciliar_pedido_em, reconciliacao }`, com o mesmo bloco `reconciliacao` de `/api/sincronizacao`. 403 com `Sec-Fetch-Site: cross-site`; 415 sem `Content-Type: application/json`. Veja "Pedido de reconciliação" abaixo |
| `GET /api/status` | Status distintos que existem no banco, com contagem (o filtro da interface vem daqui). `incluir_ausentes=true` conta também as ausentes, como a lista |
| `GET /api/sincronizacao` | Modo e motivo do coletor, carga inicial, incremental, `reconciliacao` (veja abaixo), saúde por rota, fila por prioridade, contagem local × painel, alertas, contadores e `avisos_portal` (para a faixa no topo de todas as telas, até 12): alertas abertos `mudanca_no_portal` e `portal_descontinuacao` e, derivado de `saude_rotas`, `falha_tecnica` para toda rota (menos o `painel`) em `falhando` há mais de 60 s, com `rota`, `desde`, `ultimo_sucesso_em`, `ultimo_erro` e `falhas_consecutivas`. Textos redigidos e com no máximo 300 caracteres; somem quando o alerta é resolvido ou a rota volta a `ok`. O coletor não precisa mudar |
| `GET /api/saude` | `{ ok, banco }` |

Erros de conexão com o banco respondem **503** `banco_indisponivel` (e `/api/saude` também), para a interface distinguir "banco fora" de "erro do servidor" e de "API fora do ar".

Parâmetros de `GET /api/entregas`: `status`, `busca`, `pagina` (>= 1), `por_pagina` (padrão 20, máximo 100), `ordenar` (`-criado_em` padrão, `-atualizado_em`, `atualizado_em`), `incluir_ausentes` (`true`). Parâmetro inválido responde 400. Erros são JSON `{ erro, mensagem }`.

## Decisões

| Decisão | Motivo |
|---|---|
| Paginação por offset, desempate por código, `NULLS LAST` | Sem desempate, entregas com a mesma data trocam de lugar entre páginas e a paginação repete ou pula itens |
| Busca `ILIKE` por texto literal (`%`, `_` e `\` escapados) | Sem índice de propósito: ~3 mil linhas. O curinga do usuário não pode virar padrão SQL |
| Entregas `ausente_no_portal` fora da lista, da contagem de status e da contagem local do painel por padrão | A contagem e a paginação ficam iguais às do portal |
| Pedido de atualização num só `INSERT ... SELECT ... ON CONFLICT` | Sem corrida entre checar e gravar; código inexistente não insere nada (404) |
| `sessao_portal` nunca é consultada; de `conta_estado` saem só 4 campos | Segredos nunca chegam ao navegador, mesmo se o coletor gravar algo a mais |
| Segunda barreira em `seguranca.ts`: `ultimo_erro` (rotas e fila), `motivo_modo`, `portal_url` e `alertas.detalhes` passam por redação (JWT `eyJ...`, `Bearer`, `rc_rt=`, `Cookie`/`Set-Cookie`, `/envio/<link>` viram `<REDIGIDO>`); `detalhes` que não é objeto vira `{}`; `contadores` só sai com valores numéricos (aninhados achatados como `grupo.chave`) | O coletor não deveria gravar segredo em texto livre, mas a API não confia nisso; e um valor de forma inesperada não pode derrubar a validação da resposta |
| Textos e números do banco saem anuláveis; `numeric` vira número | Uma entrega com formato inesperado aparece na lista em vez de derrubar a resposta |

## Sinal de atividade

Toda requisição a `/api/entregas*`, `/api/status` e `/api/sincronizacao` dispara, sem esperar a resposta, `UPDATE atividade_interface SET ativa_em = now() WHERE id = 1 AND (ativa_em IS NULL OR ativa_em < now() - interval '5 seconds')`: no máximo uma escrita a cada 5 s, e uma falha só vai para o log. `/api/saude` não conta. O coletor lê esse instante para acelerar o incremental enquanto alguém olha a tela. Código em `src/atividade.ts`.

## Pedido de atualização

| Regra | Motivo |
|---|---|
| O **efeito** é idempotente (uma linha por entrega, prioridade 0). A `versao` só sobe se o pedido anterior (pendente, prioridade 0) tem mais de 10 s | Cliques repetidos não mandam o coletor rebuscar a mesma entrega |
| O backoff de uma linha `pendente` **não é furado**; a resposta traz `tentativas` e `proxima_tentativa_em` | Se o portal falhou para essa entrega, furar a espera seria ser mau cliente; a interface diz "nova tentativa às HH:MM:SS (o portal falhou para esta entrega)" |
| `esgotada` volta a `pendente`, sem tentativas, para já | Pedido explícito da pessoa reabre a entrega |
| Ao virar prioridade 0, `ordem = 0` | Dentro da prioridade 0 vale a chegada |
| Recusa `Sec-Fetch-Site: cross-site` (403) e exige `Content-Type: application/json` (415) | Defesa contra pedido forjado por outra página: o tipo JSON força preflight |

## Reconciliação

O bloco `reconciliacao` de `GET /api/sincronizacao` (schema `ReconciliacaoApi` em `packages/contratos/src/api.ts`, código em `src/rotas/reconciliacao.ts`) junta o estado que o coletor grava em `estado_coletor` (migração `0003`) com o pedido da interface em `atividade_interface`:

| Campo | De onde vem |
|---|---|
| `em_andamento`, `etapa` (`lendo`, `candidatas`, `painel` ou nulo) | `varredura_etapa`; nulo = nenhuma varredura. Etapa desconhecida continua "em andamento" e sai literal |
| `percentual`, `varredura_offset`, `total_inicial` | `varredura_offset` ÷ `varredura_total_inicial` na etapa `lendo` (limitado a 100; nulo se o total é 0 ou desconhecido); 100 nas etapas seguintes; nulo sem varredura |
| `varredura_iniciada_em`, `ultima_em`, `passadas_complementares` | `varredura_iniciada_em` (da última varredura, em andamento ou concluída), `ultima_reconciliacao_em`, `varredura_passadas_complementares` |
| `pedido_em`, `pedido_pendente` | `reconciliar_pedido_em`; pendente = mais novo que `varredura_iniciada_em` (ou sem varredura anterior) |
| `resumo` | `ultima_reconciliacao_resumo` (jsonb do coletor), lido com tolerância |

A contagem local × painel e `contagem_divergente_ciclos` continuam em `contagem` (agora são varreduras seguidas com a mesma divergência).

**Resumo.** Chaves lidas: `entregas`, `divergencias`, `candidatas`, `ausentes_marcadas` (inteiros ≥ 0), `painel_confere` (booleano) e `duracao_s` (número; `duracao_ms` também serve). Chave ausente, de outro tipo ou negativa sai `null`; resumo que não é objeto (array, texto, número) sai `resumo: null`; chaves desconhecidas são ignoradas. Nada de texto livre passa por aqui. **As chaves precisam bater com as que o coletor grava** (ajuste `resumoSeguro` se o coletor usar outros nomes).

### Pedido de reconciliação

| Regra | Motivo |
|---|---|
| Um só `INSERT ... ON CONFLICT DO UPDATE ... WHERE`: grava só se não há pedido com menos de 30 s | Cliques repetidos ou duas instâncias da API gravam um pedido só (testado com 6 pedidos simultâneos); o pedido existente é devolvido com `registrado: false` |
| **Não grava com varredura em andamento** (`registrado: false`, sem alterar o pedido) | Decisão fora do plano: um pedido no meio de uma varredura faria o coletor começar outra logo depois; o botão da interface já fica desligado nesse caso |
| O coletor decide: o pedido só vale se for mais novo que o início da última varredura, e a varredura tem a menor prioridade do escalonador | A API só registra a vontade; não fala com o coletor nem com o portal |
| Recusa `Sec-Fetch-Site: cross-site` (403) e exige `Content-Type: application/json` (415) | Mesmas proteções do pedido de histórico |

## Dados de desenvolvimento

`scripts/semear.ts` **só para desenvolvimento** (em produção o coletor é o único escritor): apaga entregas, fila e alertas e gera ~1.940 entregas com o gerador do portal falso, em processo, sem rede. Inclui uma varredura de reconciliação concluída (com resumo), sem pedido pendente, e casos de borda (histórico pendente, formato inesperado, ausentes, status `retida_fiscalizacao`, campo novo, alertas, saúde de rotas). Recusa um banco cujo `estado_coletor.portal_url` aponta para um portal de verdade (use `--forcar`).

```bash
DATABASE_URL=... node apps/api/scripts/semear.ts                 # semeia
DATABASE_URL=... node apps/api/scripts/semear.ts --mutar         # semeia e muda entregas a cada 4 s
```

`--aviso-portal mudanca|descontinuacao` cria um alerta aberto do portal, para ver a faixa de aviso na interface.

`--mutar` também simula o coletor atendendo a fila de prioridade 0 e 1 (completa o histórico), para ver "buscando histórico…" sumir. Opções: `--total`, `--semente`, `--intervalo` (s), `--sem-semear`, `--forcar`.

## Testes

```bash
pnpm --filter @rotacerta/api test                                              # sem banco: só os testes puros
DATABASE_URL_TESTE=postgres://u:s@127.0.0.1:5547/rotacerta pnpm --filter @rotacerta/api test
```

`DATABASE_URL_TESTE` é só a URL do **servidor** Postgres. O apoio `packages/banco/test/apoio.ts` cria um banco temporário migrado (cópia de um modelo), o suíte o semeia e o apaga no fim: nenhum banco existente é tocado. Sem a variável, os testes de banco são pulados. Os testes de banco ficam num arquivo só porque seguem uma ordem sobre o mesmo banco semeado.
