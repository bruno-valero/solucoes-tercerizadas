# Coletor

Sincroniza as entregas do portal RotaCerta para o Postgres. Estado: **entrega 6a** (guardas, cliente HTTP, limitador, sessão, conta e modo de espera). A fase A e o incremental entram na 6b. As decisões e os motivos estão em [`docs/plano/sincronizacao.md`](../../docs/plano/sincronizacao.md); o que se sabe do portal, em [`docs/plano/portal.md`](../../docs/plano/portal.md).

## Rodar

```bash
node packages/banco/src/migrar.ts                       # com DATABASE_URL
PORTAL_URL=http://127.0.0.1:4010 RC_LOGIN=demo RC_SENHA=demo123 \
DATABASE_URL=postgres://... node apps/coletor/src/principal.ts
```

Variáveis em [`src/config.ts`](src/config.ts): `PORTAL_URL`, `RC_LOGIN`, `RC_SENHA`, `DATABASE_URL`, `TIMEOUT_MS` (15000), `LOGINS_POR_HORA` (5).

## Mapa dos módulos (`src/`)

| Módulo | Papel |
|---|---|
| `principal.ts` | Ponto de entrada: config, banco, sinais (encerramento gracioso), reinicia o laço se a partida falhar |
| `coletor.ts` | Laço: guardas → sessão → conta → ciclo; decide o modo diante de cada erro |
| `guardas.ts` | Advisory lock `727_002` numa conexão reservada; identidade do portal (URL e login) |
| `http.ts` | Cliente de baixo nível: cabeçalhos, timeout, retentativas, 429, 503 em HTML, JSON truncado, cookie `rc_rt` |
| `limitador.ts` | Concorrência 1 + balde de tokens a 50% do limite lido de `X-RateLimit-*`; pausa global |
| `sessao.ts` | Login, renovação (cookie regravado a cada troca), renovação proativa, orçamento e bloqueio de login |
| `portal.ts` | Rotas autenticadas: 401 → renova e repete uma vez; 403 → conta; validação Zod; `/conta/estado` |
| `estado.ts` | `estado_coletor.modo`/`motivo_modo` e a última resposta da conta (sem `envio_link`) |
| `telemetria.ts` | `saude_rotas` (ok/lenta/limitada/falhando) e `estado_coletor.contadores` |
| `erros.ts` | `ErroPortal`, `ErroConta`, `ErroLoginBloqueado`, `ErroCredenciais` |
| `log.ts` | Uma linha por evento: `data hora [componente] mensagem`; redige segredos por precaução |
| `tempo.ts` | `dormir` interrompível, backoff com jitter, formatação de durações |

## Modos (`estado_coletor.modo`)

| Modo | Quando | Requisições |
|---|---|---|
| `iniciando` | partida, guardas aprovadas | sessão e conta |
| `operando` | conta liberada | renovação proativa; `/conta/estado` a cada 60 s (6b: fase A e incremental) |
| `espera` | `liberado=false`, `encerrado=true`, login `acesso_expirado`/`conta_nao_ativada`, login bloqueado | `/conta/estado` a cada 60 s com a sessão existente; login só fora do bloqueio |
| `parado` | credenciais vazias ou recusadas, `PORTAL_URL` inválida, base de outro portal | nenhuma; processo vivo, motivo no banco e no log |

O processo nunca sai por causa do portal: sair faria o Compose reiniciá-lo em laço, gastando logins.

## Reação a cada falha

| Evento | Reação |
|---|---|
| 429 | Espera `Retry-After`, senão `X-RateLimit-Reset`, senão backoff exponencial; pausa todas as requisições |
| 5xx, rede, timeout, JSON truncado | Até 4 tentativas com backoff (base 1 s, teto 30 s); depois o laço tenta de novo com backoff (2 s a 60 s) |
| 503 em HTML | Igual ao 5xx, sem tentar ler JSON; saúde `falhando` com "manutenção" |
| 401 em rota autenticada | Esquece o token, renova (ou faz login) e repete uma vez |
| Renovação 401 | Sessão perdida: limpa e faz login. Renovação com rede/5xx não vira login |
| Login 429 | `login_bloqueado_ate` = `Retry-After` ou 5 min × 2ⁿ (teto 60 min), persistido |
| Login 403 | Modo de espera; próximo login não antes de 10 min (persistido) |
| Login 401 | `parado`: credenciais erradas não se corrigem sozinhas |

## Testes

`apps/coletor/test/` roda contra o portal falso in-process e um Postgres de teste (`DATABASE_URL_TESTE`; cada teste ganha um banco próprio, cópia de um modelo migrado). Sem a variável, os testes com banco são pulados. Integração do schema: `packages/banco/test/`.

```bash
docker run -d --name rc-coletor-pg -p 127.0.0.1:5546:5432 -e POSTGRES_USER=rotacerta \
  -e POSTGRES_PASSWORD=rotacerta -e POSTGRES_DB=rotacerta postgres:17
DATABASE_URL_TESTE=postgres://rotacerta:rotacerta@127.0.0.1:5546/rotacerta \
  node --test "apps/*/test/**/*.test.ts" "packages/*/test/**/*.test.ts"
```
