# Plano de trabalho

Revisão 7 — 2026-12-05 (Brasília). Rev. 7: fechamento do ponto de controle 1. Rev. 6: onda 1 e correções do ponto de controle 1. Rev. 5: resultados do lote de validação. Incorpora seis revisões críticas independentes:
- Rev. 1: Sonnet;
- Rev. 2: Sonnet e Opus;
- Rev. 3: Haiku, Sonnet e Opus.

Também incorpora verificações feitas nas amostras. Documento vivo.

## Contexto e prazos

Desafio em `desafio.md`. **Acesso ao portal até terça 08/12 07:00; envio do repositório até 08/12 11:00.** O tempo é limitado, então o planejamento formal é curto e corre em paralelo com a construção. Depois que o acesso fecha, nada mais pode ser validado contra o portal real; a partir daí, só correções triviais e documentação.

## O que já foi feito

1. Leitura do manual e transcrição para `desafio.md`.
2. Login e exploração mínima do portal; bundle do front-end salvo em `bundle/`, que pode ser servido localmente.
3. Análise estática do bundle: rotas, chamadas de API, autenticação, erros, enums.
4. Lote único de 12 requisições somente leitura, salvo em `amostras-api/` com segredos redigidos. Total até agora: ~23 requisições à API e ~8 a arquivos estáticos, nenhum 429.
5. Schemas Zod de todas as rotas (`packages/contratos`), validados contra as amostras e com testes negativos.
6. **Etapa 1:** repositório Git, com checagem de segredos, publicado como privado em `bruno-valero/solucoes-tercerizadas` (renomeado de `rotacerta-sync` por decisão do candidato: mesmo nome da pasta); README vivo; diário.
7. **Etapa 2:** lote de validação concluído (ver relatório em `amostras-api/validacao/README.md`).
8. **Onda 1 (etapas 3, 4b e 5) e ponto de controle 1:** esqueleto, schema e portal falso integrados; revisão independente (Haiku × Sonnet × Opus) e correções A–D (ver etapa 5b).
9. **Ponto de controle 1 fechado** depois da segunda rodada de revisão e dos ajustes finais (hash da reconciliação, credenciais, contingência sempre do zero, `CHECK`s), verificado com a base zerada.

## O que se sabe do portal

- **API:** JSON em `/api/_/...`. **O cabeçalho `X-RC-Client: portal-web/3.4.1` é obrigatório:** com outro valor, até o login responde `400 cliente_nao_suportado` (validado).
- **Sessão:**
  - `POST /auth/sessao` devolve um JWT (~3–4 min) e o cookie HttpOnly `rc_rt` (8 h).
  - `POST /auth/renovar` usa o cookie e **funciona com o token já expirado** (observado). **A cada renovação o cookie é trocado e o anterior é invalidado** (`401 sessao_invalida`; validado).
  - Token vencido em rota autenticada devolve 401 `token_expirado`.
  - **O login tem limite próprio** (`limite_excedido`).
  - **Um segundo login não derruba a sessão anterior** (validado).
- **Dados:**
  - `GET /v2/entregas`, paginado por offset (`pagina`, `por_pagina`).
  - **`por_pagina` é recortado em silêncio para 50** (validado): valem os valores devolvidos na resposta, não os pedidos.
  - Filtros: `status`, `uf_destino`, `busca`, `atualizado_desde`.
  - **`atualizado_desde` é inclusivo** e aceita ISO com fuso, sem fuso (lido como −03:00), UTC e só minutos (validado).
  - `ordenar` aceita `-criado_em`, `-atualizado_em` e `atualizado_em`. As **duas ordens decrescentes foram confirmadas** (validado).
  - A lista traz todos os campos escalares e a `ultima_ocorrencia`. O histórico completo só vem no detalhe.
- **Conta:**
  - `GET /conta/estado` com `liberado=false` → ambiente em preparação; com `encerrado=true` → acesso terminou.
  - O login pode falhar com `acesso_expirado` ou `conta_nao_ativada`.
- **Painel:** `GET /v2/painel/resumo` traz contagens por status e criadas por dia. Serve de auditor e de termômetro de crescimento.
- **Limite:**
  - Cabeçalhos `X-RateLimit-*` nas rotas `/v2`. **O valor mudou durante a semana:** 20 por janela com reset de 3–5 s às 19:30; **40 com reset de 2 s** às 21:20. O limite é sempre lido dos cabeçalhos, nunca fixado no código.
  - 429 → "Muitas consultas em sequência".
  - 503 em HTML = manutenção.
  - **500 `erro_interno` intermitente** observado: duas falhas seguidas, e a mesma consulta funcionou 90 s depois.
- **Volume:** 1.756 entregas às 21:20 de 04/12, **+27 em ~2 h**. O salto de criadas por dia (20 → 138 → 402) era o histórico gerado na criação da conta, não aceleração. Estimativa para a demo: **~2,5–3 mil entregas**, com o plano dimensionado com folga. A lista completa custa 36 páginas de 50.

### Fatos verificados nas amostras

**62 entregas distintas, cobrindo os 8 status** (amostras iniciais + lote de validação; detalhes e origem de cada invariante em `docs/modelo.md`). Histórico das correções: a primeira versão deste plano dizia "20/20" contando repetições (eram 16 entregas, 5 dos 8 status); o lote de validação ampliou a base.

- `atualizado_em` é igual ao `ocorrido_em` da última ocorrência (62/62).
- O status corresponde ao tipo da última ocorrência (62/62, nos 8 status); tipo novo visto na validação: `nova_tentativa` → `em_rota_entrega`.
- `entregue_em` existe se e somente se o status é `entregue` (62/62).
- Os históricos vêm em ordem cronológica, começam com `entrega_registrada` em `criado_em`, e o último item é igual a `ultima_ocorrencia` (nos históricos completos amostrados).
- Diferença de 78 contra 77 canceladas entre a lista e o painel: são capturas feitas com 15 min de intervalo. Não é inconsistência.

**Ressalvas:**
- A amostra é pequena e enviesada.
- `atualizado_em` é um **horário de negócio** (o da ocorrência), não o horário em que o portal gravou o dado. Uma ocorrência registrada com data retroativa pode ter `atualizado_em` anterior a mudanças que já vimos.
- Nada garante que uma alteração sem ocorrência avance `atualizado_em`.

Por isso há margem de sobreposição e reconciliação por conteúdo.

### Lote de validação: concluído

Executado na etapa 2: 18 requisições, 2 logins, nenhum 429. Os resultados já estão incorporados acima. O relatório completo, com evidências e o que deu errado no caminho, está em [`amostras-api/validacao/README.md`](../amostras-api/validacao/README.md).

**Ainda pendente, a observar passivamente na etapa 8, sem saturar o limite:**
- janela do limite (fixa ou deslizante, por token ou por conta);
- formato real do 429;
- "atraso de visibilidade" (`buscado_em − atualizado_em`);
- mudanças sem avanço de `atualizado_em`.

Para a última, relemos ~10 entregas após ~30 min e comparamos o hash.

Nunca provocar 429, enumerar códigos de rastreio, usar `por_pagina` extremo ou testar rotas que o front-end não usa (ex.: `/v1`). Isso parece exploração.

## Princípio de paginação

> **Paginar por offset em ordem decrescente de um campo que só cresce.**

Quando uma entrega é criada ou atualizada, ela vai para o **topo** da lista, que é a região já lida. A região ainda não lida só se desloca para baixo. O resultado são **duplicatas, inofensivas com dedupe, nunca saltos**. Saltos só acontecem com remoções ou empates instáveis, e são pegos pela autoverificação contra `total`.

Esse princípio corrige dois erros das revisões anteriores:
- **Ordem crescente com offset pula itens:** uma entrega atualizada sai do meio e todas as seguintes recuam uma posição (achado da Rev. 2).
- **O "keyset sempre na página 1" era ambíguo** e dependia de a semântica de `atualizado_desde` ser exata (achado da Rev. 3).

## Decisões

### Arquitetura

| Decisão | Motivo |
|---|---|
| TypeScript em tudo (Node 24, pnpm, Zod 4, React, PostgreSQL) | Uma tipagem compartilhada; o candidato domina TS |
| O banco é o cache: a interface só lê do nosso banco | Portal fora do ar não derruba a interface |
| Compose com Postgres (com healthcheck) e **uma imagem da aplicação**. Um serviço `migrar` roda uma vez e os demais dependem dele. `api` serve a API e a interface estática. `coletor` roda isolado, com **uma única instância** garantida por `pg_advisory_lock` | Menos peças; sem corrida de migrações; sem dois coletores com duas sessões |
| Portal falso mínimo, com o mesmo código em dois modos: servidor executável e servidor in-process nos testes. Fixtures = respostas reais. Gerador de milhares de entregas pela máquina de estados. Falhas injetáveis: 429, 503 HTML, 401, lentidão, JSON truncado, campo novo, `liberado=false`, `encerrado=true`, remoção, data retroativa, data futura, mudança sem ocorrência. Serve o `bundle/` versionado | Testar sem tráfego observado e cobrir os cenários de correção. É também a **contingência da demo** (`PORTAL_URL` apontando para o falso, documentado com honestidade no README) caso o acesso esteja fechado |

### Bibliotecas e execução (etapa 2b, revisada por Haiku × Sonnet × Opus)

| Parte | Escolha | Motivo |
|---|---|---|
| Banco | PostgreSQL 17 + **postgres.js** + **SQL puro** | Upsert condicional, transação e `pg_advisory_lock` (numa conexão reservada, `sql.reserve()`) ficam explícitos e defensáveis. **Prisma rejeitado** por unanimidade: lock por conexão contra pool, upsert sem condição, SQL escondido nos pontos centrais, risco no build |
| Migrações | Arquivos `.sql` numerados + migrador próprio (tabela de controle) no serviço `migrar` | Sem CLI extra na imagem; fácil de explicar |
| Testes | **`node:test`** nativo | Mesmo runtime de produção (`.ts` direto no Node 24), sem dependência |
| API | **Fastify** + `@fastify/static` (serve a interface); validação com os schemas Zod diretamente, sem type-provider | Leve; um processo serve API e interface |
| Interface | **React + Vite + TanStack Query**, sem roteador pesado | `refetchInterval` dá o polling pronto; build estático num estágio do Dockerfile multi-stage |
| Postgres | Serviço no Compose, healthcheck **por TCP** (`pg_isready -h 127.0.0.1`), porta do host diferente de 5432, publicada **só em `127.0.0.1`** (API também); migrador com novas tentativas de conexão e **checksum** das migrações | Pelo socket Unix, o servidor temporário do initdb respondia "pronto" cedo demais; o banco guarda a sessão do portal |
| Subir o projeto | **Makefile fino sobre o `docker compose`**; o README mostra também os comandos `docker compose` equivalentes | Poucos comandos para a demo, sem depender de `make` (ausente no Windows) |

Alvos do Makefile:

| Alvo | O que faz |
|---|---|
| `make local` | Sobe **tudo** no Docker (build, banco, migração, API, coletor) e mostra os logs. Caminho da demo |
| `make dev` | Para o coletor e a API do Docker; sobe só o Postgres; API, coletor e interface no host, com recarga automática |
| `make zerar` | Apaga a base **e a sessão salva** (o próximo início gasta um login) |
| `make do-zero` | `zerar` + build sem cache + `local`: ensaio cronometrado |
| `make logs` / `make parar` | Logs do coletor / para os serviços mantendo os dados |
| `make testar` | Typecheck, validação das amostras e testes |
| `make falso` / `falso-parar` | Contingência contra o portal falso, em **projeto e volume separados** (`-p rotacerta-falso`) e **sempre do zero** (`falso` apaga a base antes de subir; `falso-parar` também): o falso guarda as entregas só na memória e as regenera ao reiniciar, então uma base que sobrevivesse a ele ficaria com dados que ele não tem. `docker-compose.falso.yml` acrescenta o serviço do falso (com healthcheck, e o coletor espera por ele) e troca destino e credenciais do coletor (`demo`): as credenciais reais nunca chegam à contingência. Portas próprias; o falso fica em `localhost:4010` (front-end original e `/_controle`) |
| `make credenciais` | Usado por `local`, `do-zero` e `dev`: falha antes de qualquer requisição se `RC_LOGIN`/`RC_SENHA` estiverem vazios, só com aspas (`""`, `''`) ou só com espaços (um login vazio gastaria o limite de login do portal). O coletor repete a checagem ao iniciar (etapa 6), cobrindo `docker compose up` direto |

Cuidados: receitas com TAB e `.PHONY`; `--wait` depende do healthcheck; não copiar `.env.example` por cima de um `.env` existente; credenciais só no serviço `coletor`, também no `make dev` (a API e o migrador recebem só `DATABASE_URL` e `PORTA_API`); senha com caracteres especiais vai entre **aspas simples** no `.env` (lidas literalmente pelo Compose e pelo Node); a API escuta só em `127.0.0.1` no host e em `0.0.0.0` dentro do contêiner; `.gitattributes` fixa LF nos `.sql` (o checksum do migrador); o migrador falha se uma migração aplicada foi editada **ou apagada**; a identidade do portal (URL e login) fica gravada no banco e o coletor recusa misturar bases.

### Sessão e conta

| Decisão | Motivo |
|---|---|
| **Sessão persistida no Postgres**: `rc_rt` e JWT, nunca em log. **O cookie novo é gravado a cada renovação**, na mesma operação | Reinícios não gastam login; a renovação invalida o cookie anterior, então perder o novo significa perder a sessão |
| Renovação sob **lock**; login só se a renovação falhar; relogin com backoff respeitando `limite_excedido`; **contador e orçamento de logins** no log | O limite do login pode bloquear justamente na demo |
| `/conta/estado` com `liberado=false`, `encerrado=true` ou login `acesso_expirado` → **modo de espera**: consulta `/conta/estado` a cada ~60 s **com a sessão existente** (renovando, sem novo login; a rota exige sessão); se não houver sessão válida, tenta login raramente, dentro do orçamento de logins e respeitando `login_bloqueado_ate`; mostra o estado na interface e retoma sozinho. **O processo nunca sai** | A equipe pode alternar esses estados; sair causaria laço de reinício e de logins |
| Política de concorrência com o navegador definida depois do lote de validação | Se uma sessão derruba a outra, a demo precisa de um roteiro |

### Sincronização

| Decisão | Motivo |
|---|---|
| **Um único escalonador** com **concorrência 1** e um **limitador global** (balde de tokens com taxa abaixo do limite **lido dos cabeçalhos**, que já mudou de 20 para 40; respeita `Retry-After`, depois `X-RateLimit-Reset`, depois backoff exponencial). Toda requisição passa por ele. **Timeout** por requisição. **5xx: retentar com backoff** e degradar a saúde da rota | Ordem de aplicação garantida; `Remaining` coerente; bom cliente; 500 intermitente observado na validação |
| Paginação usa o `por_pagina` e o `total_paginas` **devolvidos na resposta** | O portal recorta `por_pagina` em silêncio para 50 |
| Prioridades na fila do escalonador: **detalhe pedido pela interface** > **incremental** > detalhes de mudanças > detalhes de não finais (mais recentes primeiro) > detalhes de finais > reconciliação. Fila deduplicada por código (pedido repetido eleva a prioridade, não duplica) | O que a equipe olha vem primeiro; o incremental nunca espera a carga |
| **Fase A:** `ordenar=-criado_em`, `por_pagina` máximo aceito, dedupe. Lê `total` no início. **Autoverificação:** códigos distintos ≥ `total` e soma do `painel/resumo`; se faltar, faz passada complementar. O cursor da fase A e a marca "fase A concluída" ficam persistidos. Reinício: retoma o cursor (upsert torna seguro refazer páginas) | Princípio de paginação; critério explícito de "carga completa"; reinício definido |
| **Incremental:** a cada 5–10 s com jitter (modo demo; 30–60 s em modo repouso), `ordenar=-atualizado_em` da página 1 em diante até achar item com `atualizado_em < marca − margem`; dedupe; a marca avança para o maior `atualizado_em` visto, **limitada pelo relógio do portal** (cabeçalho `Date`). `atualizado_desde = marca − margem` só como otimização, se validado. Roda **durante** a fase B | Princípio de paginação; margem cobre empates, gravação atrasada e datas um pouco retroativas; data futura não cega o incremental; tráfego ocioso baixo |
| **Margem** inicial de alguns minutos, calibrada pelo atraso de visibilidade medido na etapa 7 | Valor fundamentado em medição, não em chute |
| **Gravação:** com concorrência 1, as respostas são aplicadas na ordem. Se `atualizado_em` regredir, o detalhe é buscado de novo; **confirmada a regressão, o portal vence** e o log registra a anomalia | Resolve a tensão entre "não regredir por erro" e "o portal é a fonte da verdade" |
| **Histórico** substituído por inteiro a cada detalhe, na **mesma transação** da entrega. `historico_ate` = `atualizado_em` do detalhe aplicado. **Pendente** se `atualizado_em ≠ historico_ate` **ou** se a `ultima_ocorrencia` da lista for diferente da última guardada. Se o histórico novo vier **menor** que o guardado, grava mas alerta | Atomicidade; não depende só da hipótese sobre `atualizado_em` |
| Detalhe com falha: tentativas limitadas com backoff; 404 → candidata a ausente; `formato_inesperado` → grava o bruto e alerta | Itens problemáticos não consomem o orçamento para sempre |
| **Reconciliação** periódica (período definido pelo orçamento medido; ~15–30 min no modo demo): varredura completa por `-criado_em` comparando o **hash dos campos do contrato** (`hashEntregaLista` em `packages/contratos`: só os campos de `EntregaResumo`, incluindo `ultima_ocorrencia`, com chaves ordenadas); divergência → detalhe. Campos desconhecidos ficam só no JSON bruto: um campo novo no portal não muda o hash de todas as entregas (o que pediria ~3 mil detalhes de uma vez), nem uma reordenação de chaves. **O bruto vem sempre da lista**; o detalhe só troca o histórico. Uma entrega só vira `ausente_no_portal` se faltar numa **varredura completa sem erro** **e** o detalhe devolver **404**; volta ao normal se reaparecer. Contagens contra `painel/resumo` só alertam após divergência persistente em 2 ciclos | Pega mudanças sem ocorrência, ocorrências retroativas e remoções, sem falso alarme na frente da equipe |

### Dados e validação

| Decisão | Motivo |
|---|---|
| Por item, só `codigo_rastreio` é obrigatório (`atualizado_em` ausente ou inválido também vira `formato_inesperado`; a varredura cobre a entrega). Se o item não passa no schema completo: o **JSON bruto** (a verdade mais recente) é gravado, os campos tipados que falharam **mantêm o valor anterior**, a entrega fica marcada `formato_inesperado` com a lista de campos, e há aviso no log e na interface. **Um item nunca derruba a página nem o ciclo** | "Não deve quebrar" sem esconder a quebra de contrato |
| Envelope inesperado (sem `itens` ou `total`) → falha da rota: saúde degradada e backoff | Distingue item ruim de rota ruim |
| JSON bruto guardado; campos desconhecidos preservados nele; enums abertos | Preserva informação nova e o texto original das datas |
| `CHECK`s no banco **só no que o nosso código escreve** (contadores, offsets, coerência como `ausente_no_portal ⇔ ausente_desde`); **nunca em dado do portal**: o banco só saberia recusar a gravação. Quebra de formato (ex.: `valor_frete` como texto) é marcada `formato_inesperado` pela validação Zod; valor estranho em formato válido (ex.: frete negativo) é gravado como veio | Um bug do coletor vira erro visível, e um dado estranho do portal não faz a entrega se perder |
| Status **gravado literalmente**; a máquina de estados (status × última ocorrência) só gera alertas | "Guarde o status como o portal informa" |
| `numeric` para dinheiro e peso; `timestamptz` para datas | Float acumula erro; fuso explícito |
| Nunca registrar token, cookie, senha ou `envio_link`; `.gitignore` cobre `.env` e `.env.*`, exceto `.env.example` | Credenciais fora do código e dos logs |
| `X-RC-Client: portal-web/3.4.1` (obrigatório) e **`User-Agent` próprio** (`rotacerta-sync/x`), com a decisão explicada no README | O portal recusa outro valor de `X-RC-Client` (validado); a identificação honesta fica no `User-Agent`, que ele não verifica |

### Interface

| Decisão | Motivo |
|---|---|
| Lista com filtro por status, paginação e busca; ordenação e 20 por página como o portal. **Valores do filtro de status vindos do banco**, não de uma lista fixa | Requisito; comparação lado a lado; status novo aparece sozinho |
| **Atualização automática** (polling da API a cada 3–5 s) e "sincronizado há X s" | "Tempo próximo ao real" diante da equipe |
| Ao abrir o detalhe de uma entrega com histórico pendente, a interface **pede o detalhe com prioridade máxima** (via fila no banco) e mostra "buscando…". Enquanto isso, destaca a `ultima_ocorrencia` da lista com "atualizando" | Na demo, nenhuma entrega aberta fica com o histórico velho; a carga longa não aparece como erro |
| Entregas `ausente_no_portal` escondidas por padrão, com filtro próprio | Contagem e paginação iguais às do portal |
| Página **"Sincronização"**: modo do coletor, último ciclo, saúde por rota, fila e progresso da carga, históricos pendentes, contagem local × `painel/resumo`, entregas ausentes e com formato inesperado, contadores de requisições e logins | Prova ao vivo; feedback gradual; complementa os logs |

## Sequência de etapas

Cada etapa começa quando a anterior termina; não há agenda por dia. Regra de tempo: a etapa 13 precisa acontecer **com folga antes do fim do acesso** (terça 07:00).

| # | Etapa | Depende de |
|---|---|---|
| 1 | `git init` com checagem de segredos; diário (`docs/jornada.md`), atualizado em tempo real a partir daqui | — |
| 2 | Lote de validação no portal ✅ | 1 |
| 2b | Escolha de bibliotecas e da forma de subir o projeto, revisada por Haiku × Sonnet × Opus ✅ (ver "Bibliotecas e execução") | 2 |
| 3 | Esqueleto andante: Compose (Postgres, `migrar`, `api`, `coletor` vazios), imagem única, Makefile ✅ | 2b |
| 4 | `docs/modelo.md`: máquina de estados, invariantes, modelo de carga ✅ | 2 |
| 4b | **Schema do banco** (migração SQL inicial): contrato entre coletor e API ✅ | 4 (paralelo a 3 e 5) |
| 5 | Portal falso mínimo, com gerador de volume ✅ | 2 |
| 5b | **Correções do ponto de controle 1** (A: bloqueadores da demo; B: schema; C: fidelidade do portal falso; D: textos), **nova revisão independente** dos três modelos e ajustes finais ✅ | 3, 4b, 5 |
| 6 | Núcleo do coletor. **Abre com:** teste de integração do `packages/banco` (migração, `CHECK`s, upsert); **guardas de partida** antes de qualquer requisição (advisory lock próprio, com chave diferente da do migrador; checagem atômica da identidade do portal; credenciais vazias → modo `parado`). **Depois:** escalonador, limitador, timeout, tratamento de 429/503, sessão persistida, modo de espera, fase A, fila de detalhes e incremental | 5b |
| 7 | **Testes de cenário** no portal falso: com mutações concorrentes durante a carga (atualização, remoção, empate, data retroativa, data futura, mudança sem ocorrência, 429, 503, sessão derrubada), conferir que **base = portal** | 6 |
| 8 | **Primeira corrida completa contra o portal real**, em modo repouso: medir duração da carga, atraso de visibilidade, comportamento do limite e da sessão; reconciliação em **modo observação**; reler ~10 entregas após ~30 min | 7 |
| 9 | Reconciliação completa; ajustes a partir das medições | 8 |
| 10 | API e interface (lista, detalhe com busca sob demanda, atualização automática, página Sincronização) | 3 (paralelo a 5–9, com dados do portal falso) |
| 11 | DDD estratégico em 1 página — **extra**, não bloqueia nada | 4 |
| 12 | README (com seção explícita **"como descobri o funcionamento do portal"**, vinda de `jornada.md`), `.env.example`, roteiro da demo (o que mostrar para cada falha provável, quais linhas de log apontar, o que dizer enquanto a fase B corre) | 9, 10 |
| 13 | **Ensaio final contra o portal real**: clone limpo em outra pasta, base vazia, **build do zero cronometrado** | 12 |
| 14 | **Envio preliminar**; correções; envio final até terça 11:00 | 13 |

**Revisão independente em cada ponto de controle.** Ao fim de cada ponto abaixo, o código é revisado por três agentes (Haiku × Sonnet × Opus), sem o contexto da conversa, com o mesmo prompt; as conclusões são comparadas antes de seguir:
1. onda 1 (etapas 3, 4b e 5) — **fechado** após duas rodadas;
2. núcleo do coletor e testes de cenário (etapas 6 e 7) — **o mais importante**;
3. API e interface (etapa 10).

**Orçamento de cargas completas no portal real:**
- 1 na etapa 8;
- no máximo 1 repetição depois das correções;
- 1 no ensaio (etapa 13);
- a da demo.

**Caminho mínimo, se o tempo apertar** (nesta ordem):
1. Esqueleto do Compose.
2. Coletor com escalonador, limitador, sessão persistida, modo de espera, fase A com autoverificação e fila de detalhes.
3. Incremental com margem.
4. API de lista e detalhe.
5. Interface com atualização automática e busca de detalhe sob demanda.
6. Reconciliação por contagem.
7. README honesto.

**Extras:**
- busca;
- página Sincronização completa;
- reconciliação por hash;
- falhas avançadas no portal falso;
- DDD;
- mapa de contexto.

## Documentação (curta, em paralelo)

- `docs/jornada.md`: diário cronológico, 3–5 linhas por marco. Registra o que se pediu, o que a IA errou ou foi corrigida e como se percebeu, **escrito à medida que acontece**. É material da Parte 2 da demo. Episódios já ocorridos que precisam constar:
  - leitura do PDF com o repositório vazio e conversão para Markdown;
  - login e mapeamento das requisições a partir do bundle;
  - `index.html` que não abria (erro de caminho da IA) e a porta 8000 ocupada;
  - tipagem com Zod e testes negativos;
  - ideias do candidato: portal falso, falha parcial por rota, matematizar (grafos), DDD;
  - regras do candidato para agentes (nunca Fable sem ordem direta; modelo e esforço proporcionais);
  - análise das skills de DDD;
  - **rodadas de revisão por agentes**, propostas pelo candidato:
    - Rev. 1: Sonnet;
    - Rev. 2: Sonnet × Opus;
    - Rev. 3: Haiku × Sonnet × Opus.
    
    Com o que cada rodada encontrou, incluindo o bug de paginação e o erro factual "20/20" (eram 16 entregas), e a comparação entre os modelos;
  - decisão de não perguntar à equipe e preparar o sistema para o pior caso.
- `docs/modelo.md`: máquina de estados (Mermaid), invariantes I1…In (observada × hipótese), modelo de carga e o princípio de paginação.
- `docs/dominio.md` (extra): DDD estratégico em 1 página.
- `docs/plans/` (só se necessário): plano específico de uma etapa que precise de um, com nome ordenado (ex.: `06-coletor.md`), formando a linha do tempo dos planejamentos.
- `README.md`: documento vivo desde o início, atualizado a cada etapa concluída.
- Decisões: neste plano.

Tudo deve ser revisado e entendido pelo candidato: na demo, ele precisa explicar com as próprias palavras. As revisões apontaram que mecanismos demais aumentam a superfície da defesa; por isso a Rev. 4 trocou percentuais adaptativos por um limitador único e unificou a paginação num só princípio.

## Ações que dependem do candidato

- ~~Perguntar à equipe como a demo acessa o portal depois que os dados fecham~~ → **decidido: não perguntar.** Lidar com pouca informação faz parte da avaliação, e o manual recusa dúvidas sobre o portal "porque descobrir isso é o desafio". O sistema é preparado para os dois casos:
  - **melhor caso:** acesso reaberto, sincronização normal;
  - **pior caso:** modo de espera com dados já sincronizados, retomada automática e contingência com o portal falso, documentada com honestidade no README.
- ~~Repositório público ou privado~~ → **decidido:** privado no GitHub do candidato durante o desenvolvimento e publicado depois. Se continuar privado no envio, dar acesso de leitura ao usuário que a equipe informar.
- ~~`bundle/` no repositório~~ → **decidido:** vai para o repositório. *Ressalva dos três revisores da Rev. 3:* publicar o front-end do parceiro num repositório **público** pode contrariar "trate o portal como parceiro real". Reavaliar antes de tornar o repositório público.
- ~~Nome do candidato nas amostras~~ → **decidido:** mantido; o candidato não se importa.
