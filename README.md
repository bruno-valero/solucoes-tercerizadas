# RotaCerta Sync

Aplicação local que sincroniza as entregas de uma empresa a partir do **portal do embarcador da RotaCerta Logística**, guarda numa base própria e as mostra numa interface web, mantendo tudo atualizado em tempo próximo ao real.

O portal **não tem API pública nem documentação**: descobrir como ele funciona faz parte do desafio. O enunciado completo está em [`desafio.md`](desafio.md).

**Sumário:** [Subir do zero](#subir-do-zero) · [Arquitetura](#arquitetura) · [Como o portal foi descoberto](#como-o-funcionamento-do-portal-foi-descoberto) · [Sessão, limites, falhas, deduplicação e atualização](#sessão-limites-falhas-deduplicação-e-atualização) · [O que guardamos além das entregas](#o-que-guardamos-além-das-entregas) · [Logs](#logs) · [Hipóteses não confirmadas](#hipóteses-não-confirmadas) · [Uso da IA](#uso-da-ia) · [O que ficou de fora](#o-que-ficou-de-fora-e-próximos-passos) · [Documentação](#documentação) · [Desenvolvimento](#desenvolvimento)

## Subir do zero

Requisitos: Docker com Compose v2 e `make`. Node e pnpm só são necessários para desenvolver.

```bash
make env          # cria o .env a partir do .env.example (nunca sobrescreve um existente)
# edite o .env: RC_LOGIN e RC_SENHA (senha com $, # ou espaço: entre aspas simples)
make zerar        # base vazia (apaga também a sessão salva: o próximo início gasta um login)
make local        # build, banco, migrações, API + interface e coletor; segue os logs do coletor
```

A interface abre em **http://localhost:3000** assim que a API sobe; a lista se preenche durante a carga inicial. `Ctrl+C` só fecha os logs: `make logs` os reabre e `make parar` para tudo mantendo os dados. `make do-zero` faz `zerar` + build sem cache + `local` (ensaio cronometrado).

Sem `make` (por exemplo no Windows): `cp .env.example .env`, preencher, `docker compose down -v`, `docker compose up -d --build --wait` e `docker compose logs -f coletor`.

**Contingência:** `make falso` sobe tudo do zero contra o **portal falso** ([`apps/portal-falso`](apps/portal-falso/README.md)), em projeto, base e portas separados (interface em http://localhost:3001; controle de falhas em http://localhost:4010/_controle). As credenciais reais nunca chegam a ele.

## Arquitetura

```
portal RotaCerta ──HTTP──▶ coletor ──▶ PostgreSQL ◀── API (Fastify) ──▶ interface (React)
  (só o coletor fala         │            ▲               serve a API e a interface estática
   com o portal)             └── sessão, fila, estado, alertas
```

| Decisão | Por quê |
|---|---|
| **O banco é uma réplica do portal**; a interface só lê do nosso banco | Portal lento ou fora não derruba a interface; ela mostra os últimos dados e diz o que está velho e desde quando |
| **Um único coletor** (garantido por `pg_advisory_lock`) é o único que fala com o portal | Uma sessão, um ritmo, um orçamento de logins; dois coletores dobrariam o tráfego |
| **Escalonador serial**: uma requisição por vez, por prioridade (pedido da interface > incremental > históricos > carga > reconciliação) | A ordem de gravação fica determinística, e o ritmo fica fácil de controlar |
| TypeScript em tudo (Node 24, Zod 4, Fastify, React + TanStack Query) | Os mesmos schemas Zod tipam coletor, API, interface e portal falso |
| PostgreSQL 17 com **SQL puro** (postgres.js) e migrador próprio com checksum | Upsert condicional, transações e lock ficam explícitos e defensáveis |
| Docker Compose com **uma imagem**: `migrar` roda uma vez, `api` e `coletor` dependem dele | Poucos comandos e nenhuma corrida de migrações |
| Portal falso com falhas injetáveis, usado nos testes e como contingência | Testar 429, 503, sessão derrubada, remoção, data retroativa etc. sem tocar no portal real |

O detalhe e as alternativas descartadas estão em [`docs/plano/arquitetura.md`](docs/plano/arquitetura.md) e [`docs/plano/sincronizacao.md`](docs/plano/sincronizacao.md). As fronteiras de domínio estão em [`docs/dominio.md`](docs/dominio.md).

## Como o funcionamento do portal foi descoberto

1. **Navegação como usuário e leitura do HTML.** O código-fonte da página é quase vazio (`<div id="root">`): é uma aplicação React, e todo o comportamento está num único bundle JavaScript.
2. **Análise estática do bundle, sem tráfego.** O bundle foi salvo localmente ([`bundle/`](bundle/)) e lido offline. Ele revelou as rotas de página, as chamadas à API de cada página (parâmetros e frequência), o fluxo de autenticação (JWT curto renovado por cookie), os códigos de erro, os status e seus rótulos, e os filtros, incluindo `atualizado_desde`, que traz só o que mudou.
3. **Poucas requisições reais, espaçadas**, só para o que o bundle não revela: tipos de ocorrência, cabeçalhos de limite (`X-RateLimit-*`) e o formato exato das respostas. Ficaram em [`amostras-api/`](amostras-api/), com tokens e links sensíveis redigidos.
4. **Tipagem e validação.** Schemas Zod de todas as rotas ([`packages/contratos`](packages/contratos/src/portal.ts)), cada campo marcado como *observado* ou *inferido*, validados contra todas as amostras.
5. **Lote de validação** de 18 requisições somente leitura ([relatório](amostras-api/validacao/README.md)): `X-RC-Client` obrigatório, a renovação troca o cookie, `por_pagina` limitado a 50, `atualizado_desde` inclusivo, ordens decrescentes funcionam, um segundo login não derruba o primeiro, e o limite mudou de 20 para 40 requisições por janela durante a semana.
6. **Sonda de versões** ([`scripts/sonda-versoes.py`](scripts/sonda-versoes.py)): só a `/v2` existe; `/v1` e `/v3` dão 404 `{"detail":"Not Found"}`.
7. **Os dados reais sincronizados** confirmaram o modelo: 2.015 históricos completos, a máquina de estados real ([`docs/modelo/estados.md`](docs/modelo/estados.md)), um campo novo (`canal_venda`), dois tipos de ocorrência desconhecidos e 33 históricos que chegaram em ordem decrescente.

O que ainda não se sabe fica no [registro de incertezas](docs/modelo/incertezas.md). O caminho completo, com os erros, está no [diário](docs/jornada.md).

## Sessão, limites, falhas, deduplicação e atualização

**Sessão.** Login com `RC_LOGIN`/`RC_SENHA`; o JWT dura ~3 min e é renovado antes de vencer pelo cookie `rc_rt`, que troca a cada renovação e é regravado na hora. A sessão fica no banco: reiniciar o coletor não gasta login. Um 401 renova e repete uma vez; só um cookie invalidado leva a um novo login, com orçamento (5 por hora) e espaçamento crescente, para nunca fazer rajada de logins. Conta em preparação, encerrada ou com acesso expirado → **modo espera**, consultando o estado da conta a cada 60 s e retomando sozinho. Senha recusada → **modo parado** (não insiste).

**Limite de requisições.** O portal anuncia 40 requisições por janela, e a janela observada variou de 2 a 13 s. O coletor lê os cabeçalhos de cada resposta e anda a **50% do anunciado**; com 10% restantes, pausa até a janela virar (o navegador da equipe gasta a mesma cota). Um 429 pausa tudo e espera `Retry-After`, senão `X-RateLimit-Reset`, senão backoff.

**Falhas.** 5xx, `503 servico_indisponivel`, 503 em HTML (manutenção), timeout e JSON truncado: até 4 tentativas com backoff e jitter, e depois o ciclo tenta de novo. No real, 16% de 500/503 num período foram absorvidos sem perda. A saúde de cada rota (ok, lenta, limitada, falhando) vai para o banco e para a interface. O processo nunca sai por causa do portal. Mudança técnica (versão da API, cliente exigido, envelope sem `itens`) é diferenciada de indisponibilidade por sinais estruturais persistentes e vira a faixa "Falha ou mudança técnica no portal"; o ajuste é uma linha no `.env` (`PORTAL_PREFIXO_DADOS`, `PORTAL_CLIENTE`).

**Deduplicação e fidelidade.** O código de rastreio é a chave primária: toda gravação é upsert. O histórico de uma entrega é substituído por inteiro numa transação, sempre **em ordem cronológica** (o coletor ordena; a ordem recebida não é confiável), sem lacunas nem duplicatas. Status e tipos são gravados literalmente; campos desconhecidos não quebram nada (ficam no JSON bruto). A sincronização verifica só invariantes de fidelidade ([`docs/modelo/invariantes.md`](docs/modelo/invariantes.md), grupo S); julgar se um dado faz sentido é de uma camada de domínio.

**Atualização** ([`apps/coletor/README.md`](apps/coletor/README.md)):
- **Carga inicial:** a lista inteira paginada por `criado_em` **decrescente**. Uma entrega criada durante a carga entra no topo já lido e gera, no pior caso, uma duplicata, nunca um salto. Uma autoverificação compara os códigos vistos com o `total`. Os históricos vêm numa fila com prioridades: abrir uma entrega na interface fura a fila.
- **Incremental:** `atualizado_desde` = marca − 5 min de margem, ordenado por `atualizado_em` decrescente; normalmente uma página. Roda a cada ~10 s com a interface aberta e ~30 s sem ela. A marca nunca passa do relógio do portal (cabeçalho `Date`).
- **Reconciliação** (a cada 15 min, ou pelo botão "Reconciliar agora" da página Sincronização): relê a lista inteira e compara o **hash dos campos do contrato**, relê o histórico das entregas não finais, marca como **ausente** a entrega que sumiu do portal (só depois de uma leitura completa e de um 404 do detalhe, com trava contra ausência em massa) e confere a contagem por status com o painel do portal. Pega o que o incremental não vê: correção sem ocorrência nova, ocorrência retroativa e remoção. Validada no real: 2.198 entregas, nenhuma divergência, painel confere.

## O que guardamos além das entregas

O desafio diz que não é necessário guardar sessões, logs e indicadores do painel. Guardamos três coisas, de propósito:
- **a sessão do portal** (token e cookie, só no banco local, nunca em log): sem ela, cada reinício gastaria um login, e o limite de login do portal é desconhecido;
- **a contagem por status do painel** (`painel_por_status`), só para conferir a nossa contagem (auditoria da réplica);
- **o estado operacional** (modo do coletor, fila de históricos, saúde por rota, alertas e contadores), que alimenta a página Sincronização.

Indicadores, mapa e gráficos não são guardados: o painel da nossa interface os calcula a partir das entregas.

## Logs

O terminal do `make local` mostra os logs do coletor, uma linha por evento (`data hora [componente] mensagem`), por exemplo `[incremental] 1 mudança(s): RC7XGVNGP7QM coletada → em_transferencia` ou `[reconciliacao] varredura 2 concluída em 1 min 5 s: 2.198 entregas, 0 divergência(s); …; painel confere`. A página **Sincronização** da interface mostra o mesmo estado: modo, carga, fila, saúde por rota, reconciliação e alertas. O roteiro da demo, com a linha de log de cada falha provável, está em [`docs/demo.md`](docs/demo.md).

## Hipóteses não confirmadas

Só confirmáveis provocando o portal, o que não fizemos ([regra 4](docs/modelo/incertezas.md#regra-de-decisão)):
- **o formato do 429** e a presença de `Retry-After` (inferidos do bundle; nunca vimos um 429, porque nunca passamos de 50% do limite);
- **o tamanho e a janela do limite de login** (`limite_excedido`): por isso a sessão é persistida e os logins têm orçamento e espaçamento.

Também não observados: o status que o portal dá às entregas paradas em `destinatario_ausente` ou `endereco_nao_localizado` (gravado literalmente quando aparecer), e a duração da carga do zero contra o real com a base atual (medida no ensaio).

## Uso da IA

O candidato decidiu o desenho e as regras; a IA (Claude, e o Codex no front-end) planejou, implementou e revisou. O plano e cada entrega passaram por revisões independentes de três modelos (Haiku × Sonnet × Opus), e cada parte foi construída por agentes em cópias isoladas do repositório. O [diário](docs/jornada.md) registra o que foi pedido, o que a IA errou e como cada erro foi percebido; um resumo está na [parte 2 do roteiro da demo](docs/demo.md#parte-2-a-conversa).

## O que ficou de fora e próximos passos

- **Análise de domínio:** valores estranhos num formato válido (ex.: frete negativo) e transições de status incomuns são gravados como vieram, sem alerta. O próximo passo é uma camada de domínio que só lê o banco ([`docs/modelo/invariantes.md`](docs/modelo/invariantes.md), grupo D).
- **Ocorrência inserida no meio do histórico de uma entrega já finalizada:** a reconciliação não relê as finais (98% da base), então isso só aparece quando alguém abre a entrega. Nenhum caso em 2.015 históricos reais.
- **Tempo real por push:** a interface consulta a API a cada 4 s; SSE ou WebSocket reduziriam o atraso e o tráfego local.
- **Interface:** responsividade e tema claro não verificados por completo; parte dos componentes ainda fora das camadas `dominio/aplicacao/adaptadores/apresentacao` ([`apps/web/README.md`](apps/web/README.md)). Sem autenticação, porque é local e escuta só em `127.0.0.1`.
- **Uma conta, uma empresa:** a base recusa misturar portais ou logins diferentes.
- **Observabilidade:** logs em texto; métricas e exportação para uma ferramenta de monitoramento seriam o passo seguinte.

## Documentação

| Documento | O que é |
|---|---|
| [`desafio.md`](desafio.md) | O manual do candidato (transcrição fiel do PDF) |
| [`docs/plano/`](docs/plano/README.md) | O plano por assunto: o que sabemos do portal, arquitetura, sincronização, dados, interface e etapas, com o porquê de cada decisão |
| [`docs/modelo/`](docs/modelo/README.md) | O modelo formal: máquina de estados, rotas, invariantes, paginação, carga e **registro de incertezas** |
| [`docs/dominio.md`](docs/dominio.md) | DDD estratégico: subdomínios, contextos e fronteiras |
| [`docs/demo.md`](docs/demo.md) | Roteiro da demonstração: o que mostrar e dizer para cada falha |
| [`docs/jornada.md`](docs/jornada.md) | O diário do trabalho e da interação entre o candidato e a IA |
| [`docs/plans/`](docs/plans/09-reconciliacao.md) | Planos específicos de etapa (reconciliação) |
| READMEs de [`coletor`](apps/coletor/README.md), [`api`](apps/api/README.md), [`web`](apps/web/README.md) e [`portal-falso`](apps/portal-falso/README.md) | Como cada parte funciona e como testá-la |

## Desenvolvimento

```
desafio.md            enunciado          packages/contratos/   schemas Zod e hash da reconciliação
docs/                 plano, modelo...   packages/banco/       migrações SQL e migrador
bundle/               front-end do portal, servível offline
amostras-api/         respostas reais, com segredos redigidos
apps/                 coletor, api, web, portal-falso
```

```bash
pnpm install
pnpm typecheck                # tipos em todos os pacotes
pnpm verificar-amostras       # cada resposta real contra os schemas Zod
make testar                   # typecheck, amostras e testes (os de banco exigem DATABASE_URL_TESTE)
make dev                      # só o Postgres no Docker; API, coletor e interface no host, com recarga
cd bundle && python3 -m http.server 8080   # o front-end original, offline (não fala com o portal real)
```

Os testes com banco usam um Postgres descartável ([`apps/coletor/README.md`](apps/coletor/README.md#testes)). O [arquivo de exemplo](.env.example) documenta todas as variáveis.
