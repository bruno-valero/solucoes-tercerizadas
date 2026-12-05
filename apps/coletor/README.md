# Coletor

Sincroniza as entregas do portal RotaCerta para o Postgres. Estado: **entrega 6a** (guardas, cliente HTTP, limitador, sessão, conta e modo de espera), com as correções da revisão. A fase A e o incremental entram na 6b. As decisões e os motivos estão em [`docs/plano/sincronizacao.md`](../../docs/plano/sincronizacao.md); o que se sabe do portal, em [`docs/plano/portal.md`](../../docs/plano/portal.md).

## Rodar

```bash
node packages/banco/src/migrar.ts                       # com DATABASE_URL
PORTAL_URL=http://127.0.0.1:4010 RC_LOGIN=demo RC_SENHA=demo123 \
DATABASE_URL=postgres://... node apps/coletor/src/principal.ts
```

Variáveis em [`src/config.ts`](src/config.ts): `PORTAL_URL`, `RC_LOGIN`, `RC_SENHA` (só `trim`, igual para checar e enviar), `DATABASE_URL`, `TIMEOUT_MS` (15000), `TIMEOUT_AUTH_MS` (30000), `LOGINS_POR_HORA` (5). No Compose, `stop_grace_period: 40s` cobre uma renovação em andamento.

## Mapa dos módulos (`src/`)

| Módulo | Papel |
|---|---|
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
| `operando` | conta liberada | renovação proativa; `/conta/estado` a cada 60 s (6b: fase A e incremental) |
| `espera` | `liberado=false`, `encerrado=true`, login recusado pela conta, login adiado | `/conta/estado` a cada 60 s com a sessão existente; login só fora do adiamento |
| `parado` | credenciais vazias ou recusadas, `PORTAL_URL` inválida, base de outro portal | nenhuma; processo vivo, **sem o lock**, motivo no banco e no log |

O processo nunca sai por causa do portal: sair faria o Compose reiniciá-lo em laço, gastando logins. A configuração é checada antes do lock, e o modo `parado` solta o lock: um coletor mal configurado nunca bloqueia o correto.

## Limitador

Uma requisição por vez, com um **intervalo mínimo entre requisições ajustado pelos cabeçalhos**: `intervalo = janela ÷ (50% × X-RateLimit-Limit)`, com a janela estimada pelo maior `X-RateLimit-Reset` recente (teto de 60 s), e nunca mais que 10 req/s. Antes do primeiro cabeçalho, 2 req/s. Com `Remaining` ≤ 10% do limite, pausa até o `Reset`. Um 429 pausa todas as requisições, e a pausa é aplicada antes de a próxima sair.

## Reação a cada resposta

| Rota | Resposta | Ação |
|---|---|---|
| qualquer | 429 | Espera `Retry-After` (teto 1 h), senão `X-RateLimit-Reset`, senão backoff exponencial; pausa global (exceto login) |
| qualquer | 5xx, rede, timeout, JSON truncado, 503 HTML | Até 4 tentativas com backoff (base 1 s, teto 30 s); depois o laço tenta de novo (2 s a 60 s) |
| autenticada | 401 | Esquece o token usado, renova (ou faz login) e repete uma vez |
| autenticada | 403 | Modo de espera (conta) |
| renovar | 200 | Token e cookie novos gravados; sem `Set-Cookie`: aviso e alerta |
| renovar | 401, ou código `sessao_invalida`/`token_*` | Sessão perdida: limpa e faz login |
| renovar | 403 | Modo de espera; cookie mantido |
| renovar | outro (400, 404, 3xx, 409...) | `ErroPortal` com backoff; cookie mantido, sem login |
| login | 200 | Sessão gravada; espaçamento zerado; identidade gravada no primeiro acesso; sem `Set-Cookie`: aviso e alerta |
| login | código `limite_excedido` (qualquer status) ou 429 | Bloqueio: `Retry-After`, senão 5 min × 2ⁿ (teto 60 min), persistido |
| login | código `acesso_expirado`/`conta_nao_ativada`, ou 403 com código | Espera; próximo login após 90 s × 2ⁿ (teto 60 min), persistido |
| login | código `credenciais_invalidas` | `parado` (só uma correção humana resolve) |
| login | sem resposta da aplicação (rede, timeout, 5xx, HTML), 401 sem código, outro | `ErroPortal`; não gasta orçamento; espaçamento |

O login é classificado pelo **código** antes do status (o status do real é hipótese). Antes de cada login, `login_bloqueado_ate` recebe um **espaçamento mínimo** (60 s × 2^falhas seguidas, teto 15 min, zerado no sucesso), para que nem retentativas nem reinícios façam rajada. O orçamento (5 por hora) conta só tentativas que a aplicação respondeu em JSON.

## Testes

`apps/coletor/test/` roda contra o portal falso in-process, um servidor mínimo (`servidorStub`, para respostas que o falso não produz) e um Postgres de teste (`DATABASE_URL_TESTE`; cada teste ganha um banco próprio, cópia de um modelo migrado). Sem a variável, os testes com banco são pulados. Integração do schema: `packages/banco/test/`.

```bash
docker run -d --name rc-coletor-pg -p 127.0.0.1:5546:5432 -e POSTGRES_USER=rotacerta \
  -e POSTGRES_PASSWORD=rotacerta -e POSTGRES_DB=rotacerta postgres:17
DATABASE_URL_TESTE=postgres://rotacerta:rotacerta@127.0.0.1:5546/rotacerta \
  node --test "apps/*/test/**/*.test.ts" "packages/*/test/**/*.test.ts"
```
