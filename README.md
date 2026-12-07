# RotaCerta Sync

Aplicação local que sincroniza as entregas de uma empresa a partir do **portal do embarcador da RotaCerta Logística**, guarda numa base própria e as mostra numa interface web, mantendo tudo atualizado em tempo próximo ao real.

O portal **não tem API pública nem documentação**: descobrir como ele funciona faz parte do desafio. O enunciado completo está em [`desafio.md`](desafio.md).

**Sumário:** [Subir do zero](#subir-do-zero) · [Arquitetura](#arquitetura) · [Como o portal foi descoberto](#como-o-funcionamento-do-portal-foi-descoberto) · [Sessão, limites, falhas, deduplicação e atualização](#sessão-limites-falhas-deduplicação-e-atualização) · [O que guardamos além das entregas](#o-que-guardamos-além-das-entregas) · [Segurança e dados pessoais](#segurança-e-dados-pessoais-lgpd) · [Logs](#logs) · [Hipóteses não confirmadas](#hipóteses-não-confirmadas) · [Uso da IA](#uso-da-ia) · [O que ficou de fora](#o-que-ficou-de-fora-e-próximos-passos) · [Documentação](#documentação) · [Desenvolvimento](#desenvolvimento)

## Subir do zero

Requisitos: Docker com Compose (testado com a versão 5.3; o `up --wait` precisa aceitar o serviço `migrar`, que termina sozinho) e `make`. Node e pnpm só são necessários para desenvolver.

```bash
make env          # cria o .env a partir do .env.example (nunca sobrescreve um existente)
# edite o .env: RC_LOGIN e RC_SENHA (senha com $, # ou espaço: entre aspas simples)
make zerar        # base vazia (apaga também a sessão salva: o próximo início gasta um login)
make local        # build, banco, migrações, API + interface e coletor; segue os logs do coletor
```

Ou, num passo só, depois do `make env` e do `.env` preenchido:

```bash
make do-zero      # zerar + rebuild da imagem sem cache + local: o "do zero" completo
```

No ensaio (clone limpo, base vazia), a subida levou 21 s, com as imagens base do Docker já baixadas; repetido em 07/12 com o código final, 23 s. A interface abre em **http://localhost:3000** (`PORTA_API`) assim que a API sobe; a lista se preenche durante a carga inicial. `Ctrl+C` só fecha os logs: `make logs` os reabre e `make parar` para tudo mantendo os dados.

Todos os alvos do Makefile (`make ajuda` lista os mesmos):

| Comando | O que faz |
|---|---|
| `make env` | Cria o `.env` a partir do `.env.example` (nunca sobrescreve um existente) |
| `make local` | Sobe tudo no Docker (banco, migração, API com a interface, coletor) e segue os logs do coletor; com dados, retoma de onde parou |
| `make zerar` | Apaga a base e a sessão salva do portal (containers e volume); o próximo início gasta um login |
| `make do-zero` | `zerar` + build da imagem sem cache + `local` |
| `make logs` | Reabre os logs do coletor |
| `make parar` | Para os serviços mantendo os dados |
| `make falso` | Contingência: sobe tudo do zero contra o portal falso, em projeto, base e portas separados |
| `make falso-parar` | Para a contingência e apaga a base dela |
| `make dev` | Só o Postgres no Docker; API, coletor e interface no host, com recarga (desenvolvimento) |
| `make testar` | Typecheck, validação das amostras e testes |
| `make ajuda` | Lista os alvos |

Sem `make` (por exemplo no Windows): copiar `.env.example` para `.env` e preenchê-lo, depois `docker compose down -v`, `docker compose up -d --build --wait` e `docker compose logs -f coletor`. Esse caminho não confere as credenciais antes de subir; com elas vazias, o coletor entra em modo parado sem tentar login.

**Contingência:** `make falso` sobe tudo do zero contra o **portal falso** ([`apps/portal-falso`](apps/portal-falso/README.md)), em projeto, base e portas separados (interface em http://localhost:3001; controle de falhas em http://localhost:4010/_controle). As credenciais reais nunca chegam a ele.

## Arquitetura

```
portal RotaCerta ──HTTP──▶ coletor ──▶ PostgreSQL ◀── API (Fastify) ──▶ interface (React)
  (só o coletor fala                   entregas, históricos,   serve a API e a interface estática
   com o portal)                       sessão, fila, alertas
```

| Decisão | Por quê |
|---|---|
| **O banco é uma réplica do portal**; a interface só lê do nosso banco | Portal lento ou fora não derruba a interface; ela mostra os últimos dados e diz o que está velho e desde quando |
| **Um único coletor** (lock consultivo do Postgres, `pg_try_advisory_lock`) é o único que fala com o portal | Uma sessão, um ritmo, um orçamento de logins; dois coletores dobrariam o tráfego |
| **Escalonador serial**: uma requisição por vez, por prioridade: pedido da interface > incremental (e os históricos que ele enfileira) > páginas da carga inicial > demais históricos > reconciliação | A ordem de gravação fica determinística, e o ritmo fica fácil de controlar |
| TypeScript em tudo (Node 24, Zod 4, Fastify, React + TanStack Query) | Os mesmos schemas Zod tipam coletor, API, interface e portal falso |
| PostgreSQL 17 com **SQL puro** (postgres.js) e migrador próprio com checksum | Upsert condicional, transações e lock ficam explícitos e defensáveis |
| Docker Compose com **uma imagem**: `migrar` roda uma vez, `api` e `coletor` dependem dele | Poucos comandos e nenhuma corrida de migrações |
| Portal falso com falhas injetáveis, usado nos testes e como contingência | Testar 429, 503, sessão derrubada, remoção, data retroativa etc. sem tocar no portal real |

**A interface** tem a lista com filtro por status, paginação e busca por código, nota fiscal ou destinatário; o detalhe com o histórico completo; um painel; as ocorrências; e a página **Sincronização** (o estado do coletor). Ela consulta a API a cada 4 s e destaca o que mudou ([`apps/web/README.md`](apps/web/README.md)).

O detalhe e as alternativas descartadas estão em [`docs/plano/arquitetura.md`](docs/plano/arquitetura.md) e [`docs/plano/sincronizacao.md`](docs/plano/sincronizacao.md). As fronteiras de domínio estão em [`docs/dominio.md`](docs/dominio.md).

## Como o funcionamento do portal foi descoberto

1. **Navegação como usuário, com as ferramentas do navegador** (código-fonte com Ctrl+U, aba Rede com F12). O HTML é quase vazio (`<div id="root">`): é uma aplicação React, e todo o comportamento está num único bundle JavaScript.
2. **Análise estática do bundle, sem tráfego.** O bundle foi salvo ([`bundle/`](bundle/)) e lido offline: rotas de página, chamadas à API de cada página (parâmetros e frequência), autenticação, códigos de erro, status e seus rótulos, e filtros.
3. **Poucas requisições reais, espaçadas**, só para o que o bundle não revela: tipos de ocorrência, cabeçalhos de limite (`X-RateLimit-*`) e o formato exato das respostas. Ficaram em [`amostras-api/`](amostras-api/), com tokens e links sensíveis redigidos.
4. **Tipagem e validação.** Schemas Zod de todas as rotas ([`packages/contratos`](packages/contratos/src/portal.ts)), cada campo marcado como *observado* ou *inferido*, validados contra todas as amostras.
5. **Lote de validação** ([relatório](amostras-api/validacao/README.md)): 18 requisições de leitura e 2 logins, para as dúvidas que travavam o desenho do coletor.
6. **Sonda de versões** ([`scripts/sonda-versoes.py`](scripts/sonda-versoes.py)): duas leituras, uma vez, por decisão do candidato, para estar pronto para uma mudança de versão durante a demo. Só a `/v2` existe; `/v1` e `/v3` dão 404 `{"detail":"Not Found"}`.
7. **Os dados reais sincronizados** confirmaram o modelo: 2.015 históricos completos, a máquina de estados real ([`docs/modelo/estados.md`](docs/modelo/estados.md)), um campo novo (`canal_venda`), dois tipos de ocorrência desconhecidos e 33 históricos que chegaram em ordem decrescente.

| Pergunta do desafio | O que descobrimos |
|---|---|
| Sessão: como se identifica e quando expira | Login devolve um JWT de vida curta (~3–4 min em 04/12, 2 min em 07/12: o coletor lê a validade de cada resposta); ele é renovado por um cookie `rc_rt`, que **troca a cada renovação**. Toda requisição exige o cabeçalho `X-RC-Client: portal-web/3.4.1`. Um segundo login não derruba o primeiro |
| De onde vêm os dados e como paginam | `/v2/entregas`, paginado por offset (`pagina`, `por_pagina`: máximo 50, recortado em silêncio) e com `total`; o histórico só vem no detalhe (`/v2/entregas/{código}`); `/v2/painel/resumo` traz a contagem por status |
| Filtros | `status`, `uf_destino`, `busca` e **`atualizado_desde`** (inclusivo), que traz só o que mudou; `ordenar` aceita `-criado_em`, `-atualizado_em` e `atualizado_em` |
| Muitas requisições seguidas | Cabeçalhos `X-RateLimit-Limit/Remaining/Reset`: uma cota de 40 requisições (eram 20 na mesma noite de 04/12) que se recompõe a ~40 por minuto; o `Reset` é o tempo até ela encher de novo, não uma janela fixa ([sonda de 06/12](docs/plano/portal.md#limite-de-requisições)). 500 e 503 intermitentes (16% num período de 05/12) |

O que sabemos do portal, com a origem de cada fato, está em [`docs/plano/portal.md`](docs/plano/portal.md); o que ainda não se sabe, no [registro de incertezas](docs/modelo/incertezas.md); o caminho completo, com os erros, no [diário](docs/jornada.md).

## Sessão, limites, falhas, deduplicação e atualização

**Sessão.** Login com `RC_LOGIN`/`RC_SENHA`; o JWT é renovado antes de vencer, e o cookie novo é regravado na hora. A sessão fica no banco: reiniciar o coletor não gasta login. Um 401 renova e repete uma vez; só um cookie invalidado leva a um novo login, com orçamento (5 por hora) e espaçamento crescente, para nunca fazer rajada de logins. Conta em preparação, encerrada ou com acesso expirado → **modo espera**, consultando o estado da conta a cada 60 s e retomando sozinho. Senha recusada → **modo parado** (não insiste).

**Limite de requisições.** O coletor lê os cabeçalhos de cada resposta e calcula o ritmo como **metade da cota dividida pelo `Reset`**. Como o `Reset` cresce com o uso, o ritmo cai até igualar a recomposição da cota (~0,67 requisição por segundo): o coletor anda na vazão sustentável do portal, sem 429, com metade da cota sempre guardada. Se o navegador da equipe gastar a mesma cota, o `Reset` sobe e o coletor cede sozinho; com 10% restantes, pausa até a cota encher. Um 429 pausa tudo e espera `Retry-After`, senão `X-RateLimit-Reset`, senão backoff; um 5xx que traga `Retry-After` (como um 503 de manutenção) também pausa tudo pelo tempo pedido, com teto de 1 h. Ele se apresenta como o front-end exige (`X-RC-Client`) e se identifica com honestidade no `User-Agent: rotacerta-sync/0.1`.

**Falhas.** 5xx, `503 servico_indisponivel`, 503 em HTML (manutenção), timeout e JSON truncado: até 4 tentativas com backoff e jitter, e depois o ciclo tenta de novo. No real, os 16% de 500/503 não derrubaram o coletor, e as reconciliações seguintes não acharam divergência. A saúde de cada rota (ok, lenta, limitada, falhando) vai para o banco e para a interface. O processo nunca sai por causa do portal. Indisponibilidade não consome as tentativas de um histórico: o item é adiado e retomado quando o portal volta. Só conta como falha **daquela entrega** um detalhe que dá 5xx três vezes seguidas enquanto outros detalhes respondem (timeout e rede nunca contam: lentidão do portal pode pegar só os históricos grandes); com a rota de detalhe inteira fora, nada esgota por isso, mesmo com a lista respondendo. Sozinha na fila, sem outros detalhes para comparar, ela continua sendo tratada como portal fora (adiada, ~4 requisições por minuto). Um valor que o banco recusa (ex.: caractere nulo num texto) também vira falha só daquela entrega, com o alerta "Dado recusado pelo banco", e a sincronização segue com as outras. Mudança técnica (versão da API, cliente exigido, envelope sem `itens`) é diferenciada de indisponibilidade por sinais estruturais persistentes e vira a faixa "Falha ou mudança técnica no portal". O ajuste é feito no `.env` (`PORTAL_PREFIXO_DADOS`, `PORTAL_CLIENTE`) e aplicado com `docker compose up -d coletor`, que recria só o coletor (um `restart` não relê o `.env`).

**Deduplicação e fidelidade.** O código de rastreio é a chave primária: toda gravação é upsert. Um `atualizado_em` mais antigo que o guardado não sobrescreve, a menos que o detalhe confirme a regressão. O histórico de uma entrega é substituído por inteiro numa transação, sempre **em ordem cronológica** (o coletor ordena; a ordem recebida não é confiável), sem lacunas nem duplicatas. Status e tipos são gravados literalmente; campos desconhecidos não quebram nada (ficam no JSON bruto). A sincronização verifica só invariantes de fidelidade ([`docs/modelo/invariantes.md`](docs/modelo/invariantes.md), grupo S); julgar se um dado faz sentido é de uma camada de domínio.

**Atualização** ([`apps/coletor/README.md`](apps/coletor/README.md)):
- **Carga inicial:** a lista inteira paginada por `criado_em` **decrescente**. Uma entrega criada durante a carga entra no topo já lido e, no pior caso, faz um item ser lido duas vezes (o upsert absorve), nunca pular um. Uma autoverificação compara os códigos vistos com o `total`. Os históricos vêm numa fila com prioridades: abrir uma entrega na interface fura a fila. No ensaio do zero (06/12), a lista de 2.201 entregas levou 1 min e os 2.280 históricos (incluem os das entregas criadas e alteradas durante a carga), 83 min (~0,5 por segundo); em 07/12 a conta já tinha 2.613 entregas (lista em 1 min 13 s), o que leva a carga completa a ~110 min. Esse é o teto do portal, não do coletor: foram 3.268 requisições, 15% delas retentativas de 500/503, no ritmo em que a cota se recompõe; mais rápido, só passando do limite; a interface já mostra todas as entregas depois do primeiro minuto.
- **Incremental:** `atualizado_desde` = marca − 5 min de margem (o atraso medido entre a mudança e a gravação foi de ~41 s na mediana), ordenado por `atualizado_em` decrescente; normalmente uma página. Roda a cada ~10 s com a interface aberta e ~30 s sem ela. A marca nunca passa do relógio do portal (cabeçalho `Date`).
- **Reconciliação** (a cada 15 min depois que a fila de históricos da carga esvazia, ou pelo botão "Reconciliar agora" da página Sincronização): relê a lista inteira e compara o **hash dos campos do contrato**, relê o histórico das entregas não finais, devolve à fila (com uma tentativa) até 20 históricos esgotados cuja última espera terminou há mais de 15 min (na prática, 15 a 25 min depois de esgotar), marca como **ausente** a entrega que sumiu do portal (só depois de uma leitura completa e de um 404 do detalhe, com trava contra ausência em massa; um 404 visto fora de uma varredura antecipa a próxima, no máximo uma vez por hora para cada entrega) e confere a contagem por status com o painel do portal. Pega o que o incremental não vê: correção sem ocorrência nova, ocorrência retroativa e remoção. Validada no real (06/12): 2.198 entregas, nenhuma divergência, painel confere.
- **Abrir uma entrega** pede uma releitura do histórico dela (uma por abertura, agrupada pela API): é o que pega uma ocorrência inserida no meio do histórico de uma entrega já finalizada, que a reconciliação não relê.

## O que guardamos além das entregas

O desafio diz que não é necessário guardar sessões, logs e indicadores do painel. Guardamos três coisas, de propósito:
- **a sessão do portal** (token e cookie, só no banco local, nunca em log): sem ela, cada reinício gastaria um login, e o limite de login do portal é desconhecido;
- **a contagem por status do painel** (`painel_por_status`), só para conferir a nossa contagem (auditoria da réplica);
- **o estado operacional** (modo do coletor, fila de históricos, saúde por rota, alertas e contadores), que alimenta a página Sincronização.

Indicadores, mapa e gráficos não são guardados: o painel da nossa interface os calcula a partir das entregas.

## Segurança e dados pessoais (LGPD)

- **Credenciais:** a senha do portal fica só no `.env` (fora do git e da imagem; nunca esteve no histórico). Ela sai só no login, por HTTPS, nunca vai para o banco e é redigida se aparecer num log. Não é guardada como hash porque o coletor precisa enviá-la ao portal, não conferi-la. No banco ficam só os tokens de sessão (2 min e 8 h), em texto puro, para um reinício não gastar login; a API nunca lê essa tabela. As únicas senhas no código são as do Postgres local (só em `127.0.0.1`) e as do portal falso. Recomendado: `chmod 600 .env`.
- **Dados vindos do portal são tratados como não confiáveis:** todo valor vai ao banco como parâmetro, e os nomes de coluna vêm de uma lista fixa nossa (sem SQL injection); a interface mostra tudo como texto (sem XSS); o log mostra caracteres de controle como `\n` (sem linha forjada no terminal). Testado em 07/12 com um portal falso "malicioso" ([diário, entrada 38](docs/jornada.md#38-segurança-injeção-pelo-portal-senhas-e-lgpd)).
- **LGPD:** o único dado pessoal é o nome do destinatário (com cidade e UF), quando é pessoa física; o portal não expõe CPF, endereço, telefone nem e-mail. A base guarda só o que o desafio pede, tudo é local e sem terceiros, a interface só abre em `127.0.0.1` e os logs não trazem nomes. Num produto, faltariam: prazo de retenção e exclusão (hoje só o `make zerar` apaga), criptografia em repouso do banco e dos tokens, controle de acesso na interface e um filtro no JSON bruto, que guarda o que o portal mandar.

## Logs

O terminal do `make local` mostra os logs do coletor, uma linha por evento (`data hora [componente] mensagem`). Dois exemplos reais de 06/12: `[incremental] 1 mudança(s): RC7XGVNGP7QM coletada → em_transferencia` e `[reconciliacao] varredura 2 concluída em 1 min 5 s: 2.198 entregas, 0 divergência(s); …; painel confere`. A página **Sincronização** da interface mostra o mesmo estado: modo, carga, fila, saúde por rota, reconciliação e alertas. O roteiro da demo, com a linha de log de cada falha provável, está em [`docs/demo.md`](docs/demo.md).

## Hipóteses não confirmadas

Só confirmáveis provocando o portal, o que não fizemos ([regra 4](docs/modelo/incertezas.md#regra-de-decisão)):
- **o formato do 429** e a presença de `Retry-After`: o bundle só trata o status 429 na tela, e nunca recebemos um (o limitador guarda metade da cota). A política de espera é a nossa defesa para os dois casos;
- **o tamanho e a janela do limite de login** (`limite_excedido`): por isso a sessão é persistida e os logins têm orçamento e espaçamento.

Também não observados: o status que o portal dá às entregas paradas em `destinatario_ausente` ou `endereco_nao_localizado` (gravado literalmente quando aparecer).

## Uso da IA

**Como o candidato conduziu o problema e a IA, em uma página:** [`docs/raciocinio.md`](docs/raciocinio.md) (padrões de raciocínio, o que aprendeu e onde a IA errou, cada item com link para o [diário](docs/jornada.md)).

O candidato decidiu o desenho e as regras; a IA planejou, implementou e revisou: o Claude no coletor, na API, no portal falso e na documentação, e o Codex na maior parte da interface. O plano e cada entrega passaram por revisões independentes de três modelos (Haiku × Sonnet × Opus), e as partes do Claude foram construídas por agentes em cópias isoladas do repositório. Alguns erros da IA e como foram percebidos:

| O que pedi | O que estava errado | Como percebi |
|---|---|---|
| Revisão do plano | A IA afirmou "20/20 amostras"; eram 16 entregas (contava repetições) | O Haiku, numa revisão independente, recontou |
| Desenho da paginação | Ordem crescente com offset pulava entregas | O Opus deu um contraexemplo; daí veio o princípio da ordem decrescente |
| Instruções do `.env` | A orientação de usar `$$` em senhas quebrava o login no host | O Opus testou com o Node na revisão do ponto de controle |
| Sonda de versões da API | O script enviou um login com credenciais vazias | O portal respondeu `401 credenciais_invalidas`; o script passou a recusar credenciais vazias |
| Limitação da reconciliação | A IA escreveu que abrir uma entrega já buscava o histórico atualizado; só buscava se estivesse pendente | O Opus, na revisão deste README; a interface passou a pedir a releitura a cada abertura |

O [diário](docs/jornada.md) registra o resto: o que foi pedido, o que a IA errou e o que cada revisão encontrou.

## O que ficou de fora e próximos passos

- **Análise de domínio:** valores estranhos num formato válido (ex.: frete negativo) e transições de status incomuns são gravados como vieram, sem alerta. O próximo passo é uma camada de domínio que só lê o banco ([`docs/modelo/invariantes.md`](docs/modelo/invariantes.md), grupo D).
- **Ocorrência inserida no meio do histórico de uma entrega finalizada que ninguém abre:** a reconciliação não relê as finais (98% da base), então ela só aparece quando a entrega é aberta. Nenhum caso em 2.015 históricos reais.
- **Muitas entregas não finais:** a varredura é descartada se passar de 30 min, e, quando há candidatas a ausente, a releitura das não finais entra nesse prazo (sem candidatas, a varredura conclui antes dela). A ~0,5 histórico por segundo, isso aguenta ~900 não finais; hoje são ~33. Com uma base maior, o prazo deveria valer só para a leitura da lista.
- **Senha do Postgres no `docker-compose.yml`:** é a do banco local (`rotacerta`/`rotacerta`), publicado só em `127.0.0.1`, não uma credencial do portal; as do portal ficam só no `.env`. Numa instalação compartilhada, ela iria para o `.env`.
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
| [`docs/raciocinio.md`](docs/raciocinio.md) | Síntese de uma página: como o candidato conduziu o problema e a IA, com links para o diário |
| [`docs/plans/09-reconciliacao.md`](docs/plans/09-reconciliacao.md) | Plano específico da etapa 9 (reconciliação) |
| READMEs de [`coletor`](apps/coletor/README.md), [`api`](apps/api/README.md), [`web`](apps/web/README.md) e [`portal-falso`](apps/portal-falso/README.md) | Como cada parte funciona e como testá-la |

## Desenvolvimento

Requisitos: Node 24+ e pnpm 10+.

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
make testar                   # typecheck, amostras e testes (sem DATABASE_URL_TESTE, os de banco são pulados)
make dev                      # só o Postgres no Docker; API, coletor e interface no host, com recarga
cd bundle && python3 -m http.server 8080   # o front-end original, offline (não fala com o portal real)
```

Os testes com banco usam um Postgres descartável ([`apps/coletor/README.md`](apps/coletor/README.md#testes)). O [arquivo de exemplo](.env.example) documenta as variáveis de uso comum; as de ajuste fino do coletor estão em [`apps/coletor/src/config.ts`](apps/coletor/src/config.ts).
