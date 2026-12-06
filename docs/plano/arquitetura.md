# Arquitetura e execução

## Arquitetura

| Decisão | Motivo |
|---|---|
| TypeScript em tudo (Node 24, pnpm, Zod 4, React, PostgreSQL) | Uma tipagem compartilhada entre coletor, API, interface e portal falso; o candidato domina TS |
| **O banco é uma réplica sincronizada do portal:** a interface só lê do nosso banco, nunca do portal | Portal fora do ar não derruba a interface. Não é um cache de requisições: guarda cada entrega pelo código, nada expira, e o coletor atualiza o que mudou |
| Compose com Postgres (com healthcheck) e **uma imagem da aplicação**. Um serviço `migrar` roda uma vez e os demais dependem dele. `api` serve a API e a interface estática. `coletor` roda isolado, com **uma única instância** garantida por `pg_try_advisory_lock` (o migrador usa `pg_advisory_lock`, que espera) | Menos peças; sem corrida de migrações; sem dois coletores com duas sessões |
| Portal falso (`apps/portal-falso`), com o mesmo código em dois modos: servidor executável e servidor in-process nos testes. Fixtures = respostas reais. Gerador de milhares de entregas pela máquina de estados. Falhas injetáveis (429, 503 HTML, 401, lentidão, JSON truncado, campo novo, `liberado=false`, `encerrado=true`, remoção, data retroativa, data futura, mudança sem ocorrência) pelo `/_controle`. Serve o `bundle/` versionado | Testar sem tráfego observado e cobrir os cenários de correção. É também a **contingência da demo**, documentada com honestidade no README, caso o acesso esteja fechado |

## Bibliotecas (etapa 2b, revisada por Haiku × Sonnet × Opus)

| Parte | Escolha | Motivo |
|---|---|---|
| Banco | PostgreSQL 17 + **postgres.js** + **SQL puro** | Upsert condicional, transação e `pg_advisory_lock` (numa conexão reservada, `sql.reserve()`) ficam explícitos e defensáveis. **Prisma rejeitado** por unanimidade: lock por conexão contra pool, upsert sem condição, SQL escondido nos pontos centrais, risco no build |
| Migrações | Arquivos `.sql` numerados + migrador próprio (tabela de controle com **checksum**) no serviço `migrar` | Sem CLI extra na imagem; fácil de explicar |
| Testes | **`node:test`** nativo | Mesmo runtime de produção (`.ts` direto no Node 24), sem dependência |
| API | **Fastify** + `@fastify/static` (serve a interface); validação com os schemas Zod diretamente, sem type-provider | Leve; um processo serve API e interface |
| Interface | **React + Vite + TanStack Query**, sem roteador pesado | `refetchInterval` dá o polling pronto; build estático num estágio do Dockerfile multi-stage |
| Postgres | Serviço no Compose, healthcheck **por TCP** (`pg_isready -h 127.0.0.1`), porta do host diferente de 5432, publicada **só em `127.0.0.1`** (API também); migrador com novas tentativas de conexão | Pelo socket Unix, o servidor temporário do initdb respondia "pronto" cedo demais; o banco guarda a sessão do portal |
| Subir o projeto | **Makefile fino sobre o `docker compose`**; o README traz também os comandos `docker compose` equivalentes | Poucos comandos para a demo, sem depender de `make` (ausente no Windows) |

## Alvos do Makefile

| Alvo | O que faz |
|---|---|
| `make local` | Sobe **tudo** no Docker (build, banco, migração, API, coletor) e mostra os logs. Caminho da demo |
| `make dev` | Para o coletor e a API do Docker; sobe só o Postgres; API, coletor e interface no host, com recarga automática |
| `make zerar` | Apaga a base **e a sessão salva** (o próximo início gasta um login) |
| `make do-zero` | `zerar` + build sem cache + `local`: ensaio cronometrado |
| `make logs` / `make parar` | Logs do coletor / para os serviços mantendo os dados |
| `make testar` | Typecheck, validação das amostras e testes |
| `make falso` / `falso-parar` | Contingência contra o portal falso, em **projeto e volume separados** (`-p rotacerta-falso`) e **sempre do zero** (os dois apagam a base da contingência): o falso guarda as entregas só na memória e as regenera ao reiniciar, então uma base que sobrevivesse a ele ficaria com dados que ele não tem. `docker-compose.falso.yml` acrescenta o serviço do falso (com healthcheck; o coletor espera por ele) e troca destino e credenciais do coletor (`demo`): as credenciais reais nunca chegam à contingência. O falso fica em `localhost:4010` (front-end original e `/_controle`) |
| `make credenciais` | Usado por `local`, `do-zero` e `dev`: falha antes de qualquer requisição se `RC_LOGIN`/`RC_SENHA` estiverem vazios, só com aspas (`""`, `''`) ou só com espaços (um login vazio gastaria o limite de login do portal). O coletor repete a checagem ao iniciar (etapa 6), cobrindo `docker compose up` direto |

## Cuidados

- Receitas com TAB e `.PHONY`; `--wait` depende do healthcheck.
- Não copiar `.env.example` por cima de um `.env` existente.
- Credenciais só no serviço `coletor`, também no `make dev` (a API e o migrador recebem só `DATABASE_URL` e `PORTA_API`). Senha com caracteres especiais vai entre **aspas simples** no `.env` (lidas literalmente pelo Compose e pelo Node).
- A API escuta só em `127.0.0.1` no host e em `0.0.0.0` dentro do contêiner.
- `.gitattributes` fixa LF nos `.sql`, por causa do checksum do migrador. O migrador falha se uma migração aplicada foi editada **ou apagada**.
- A identidade do portal (URL e login) fica gravada no banco, e o coletor recusa misturar bases.
