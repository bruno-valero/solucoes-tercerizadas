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
| `GET /api/entregas` | `itens`, `pagina`, `por_pagina`, `total`, `total_paginas`, `atualizado_ate` (maior `sincronizado_em`, para a interface saber se algo mudou) |
| `GET /api/entregas/:codigo` | Todos os campos, avisos (`historico_pendente`, `formato_inesperado` + `campos_invalidos`, `ausente_no_portal`), histórico completo por `seq` e alertas abertos da entrega. 404 se não existe |
| `POST /api/entregas/:codigo/atualizar` | **A única escrita.** Pede o detalhe com prioridade 0 na `fila_detalhes` (regra do coletor: `LEAST(prioridade, 0)`, `versao + 1`, `esgotada` volta a `pendente`). Idempotente; 404 se o código não existe |
| `GET /api/status` | Status distintos que existem no banco, com contagem (o filtro da interface vem daqui) |
| `GET /api/sincronizacao` | Modo e motivo do coletor, carga inicial, incremental, reconciliação, saúde por rota, fila por prioridade, contagem local × painel, alertas, contadores |
| `GET /api/saude` | `{ ok, banco }` |

Parâmetros de `GET /api/entregas`: `status`, `busca`, `pagina` (>= 1), `por_pagina` (padrão 20, máximo 100), `ordenar` (`-criado_em` padrão, `-atualizado_em`, `atualizado_em`), `incluir_ausentes` (`true`). Parâmetro inválido responde 400. Erros são JSON `{ erro, mensagem }`.

## Decisões

| Decisão | Motivo |
|---|---|
| Paginação por offset, desempate por código, `NULLS LAST` | Sem desempate, entregas com a mesma data trocam de lugar entre páginas e a paginação repete ou pula itens |
| Busca `ILIKE` por texto literal (`%`, `_` e `\` escapados) | Sem índice de propósito: ~3 mil linhas. O curinga do usuário não pode virar padrão SQL |
| Entregas `ausente_no_portal` fora da lista, da contagem de status e da contagem local do painel por padrão | A contagem e a paginação ficam iguais às do portal |
| Pedido de atualização num só `INSERT ... SELECT ... ON CONFLICT` | Sem corrida entre checar e gravar; código inexistente não insere nada (404) |
| `sessao_portal` nunca é consultada; de `conta_estado` saem só 4 campos; chaves sensíveis de `contadores` são filtradas | Segredos nunca chegam ao navegador, mesmo se o coletor gravar algo a mais |
| Textos e números do banco saem anuláveis; `numeric` vira número | Uma entrega com formato inesperado aparece na lista em vez de derrubar a resposta |

## Dados de desenvolvimento

`scripts/semear.ts` **só para desenvolvimento** (em produção o coletor é o único escritor): apaga entregas, fila e alertas e gera ~1.940 entregas com o gerador do portal falso, em processo, sem rede. Inclui casos de borda (histórico pendente, formato inesperado, ausentes, status `retida_fiscalizacao`, campo novo, alertas, saúde de rotas). Recusa um banco cujo `estado_coletor.portal_url` aponta para um portal de verdade (use `--forcar`).

```bash
DATABASE_URL=... node apps/api/scripts/semear.ts                 # semeia
DATABASE_URL=... node apps/api/scripts/semear.ts --mutar         # semeia e muda entregas a cada 4 s
```

`--mutar` também simula o coletor atendendo a fila de prioridade 0 e 1 (completa o histórico), para ver "buscando histórico…" sumir. Opções: `--total`, `--semente`, `--intervalo` (s), `--sem-semear`, `--forcar`.

## Testes

```bash
pnpm --filter @rotacerta/api test                                        # sem banco: só os testes puros
DATABASE_URL_TESTE=postgres://.../teste pnpm --filter @rotacerta/api test  # com o banco de teste migrado
```

Sem `DATABASE_URL_TESTE` os testes de banco são pulados. **Com ela, o semeador apaga entregas, fila e alertas desse banco.** Os testes ficam num arquivo só porque compartilham o banco.
