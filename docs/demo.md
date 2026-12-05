# Roteiro da demonstração

Parte da etapa 12. A demo tem ~35 min ([`desafio.md`](../desafio.md), seção 6): **parte 1** (~20 min) sobe do zero, mostra a carga inicial e a sincronia enquanto a equipe provoca situações **não anunciadas** no portal; **parte 2** (~15 min) é a conversa sobre a solução e o uso da IA.

**Sumário:** [Antes da chamada](#antes-da-chamada) · [Parte 1](#parte-1-subir-carregar-e-manter-em-dia) · [Falhas prováveis](#falhas-prováveis-o-que-acontece-e-o-que-mostrar) · [Plano B](#plano-b) · [Parte 2](#parte-2-a-conversa) · [Não fazer](#não-fazer)

## Antes da chamada

- **Ensaio** (etapa 13): clone limpo, `.env` preenchido, `make do-zero` cronometrado contra o portal real.
- `.env` com `RC_LOGIN` e `RC_SENHA` (senha com caracteres especiais entre aspas simples). `make local` recusa credenciais vazias.
- **Tela:** um terminal com `make logs` (logs do coletor) e o navegador com três abas: a nossa interface (`http://localhost:3000`), a página **Sincronização** dela e o portal real (para comparar lado a lado).
- **Contingência pronta:** `make falso` já ensaiado (portal falso em `http://localhost:4010`, interface em `:3001`).

## Parte 1: subir, carregar e manter em dia

| Momento | O que fazer e mostrar | O que dizer |
|---|---|---|
| Subir do zero | `make zerar` (base vazia) e `make local`. ~30 s com a imagem em cache; no clone limpo o build demora mais (medir no ensaio) | "Uma imagem, quatro serviços: banco, migração, API com a interface, e o coletor, o único que fala com o portal" |
| Login | log `[sessao] login nº 1` | "A sessão fica no banco: um reinício não gasta login; o cookie troca a cada renovação e é regravado na hora" |
| Lista completa | `[carga] página x/y…` e `[carga] autoverificação ok: N entregas distintas vistas ≥ total N` | "Paginação por offset em ordem **decrescente** de `criado_em`: uma entrega nova vai para o topo já lido e gera duplicata, nunca salto. A autoverificação confere o total" |
| Históricos | `[detalhes] N históricos buscados (x/s); na fila: N; ~T restantes` | "O histórico só vem no detalhe: uma requisição por entrega, a **50% do limite** que o portal anuncia nos cabeçalhos. Com o limite de hoje (40 a cada ~7 s), ~2 mil históricos levam ~10–12 min" |
| Enquanto os históricos carregam | abrir uma entrega na interface: "buscando histórico…" e o histórico aparece em segundos | "A interface já mostra **todas** as entregas; ao abrir uma, o histórico dela fura a fila" |
| Em dia | `[incremental] N mudança(s): CÓDIGO status → status` e o destaque da linha na interface | "A cada ~10 s com a tela aberta (~30 s em repouso) pergunto ao portal só o que mudou (`atualizado_desde`), uma requisição. Nunca mais que ~3 abas do próprio portal" |

## Falhas prováveis: o que acontece e o que mostrar

| A equipe provoca | O coletor faz | Log a apontar | Interface |
|---|---|---|---|
| Limite menor ou rajada de 429 | ajusta o ritmo pelos cabeçalhos; no 429 espera `Retry-After` (ou `Reset`, ou backoff) e pausa tudo | `[limite] portal anuncia 40 requisições por ~N s: ritmo ajustado…`; `[http] 429 em … aguardando N s` | rota "limitada" na Sincronização |
| 500 ou 503 intermitente | retenta com backoff; o item do histórico volta para a fila e é buscado depois | `[saude] lista: ok → falhando (503 servico_indisponivel)` e depois `falhando → ok` | a saúde da rota muda e volta |
| Rota fora por mais de 60 s | continua o resto; os dados daquela parte envelhecem | `[saude] … falhando` | faixa "Falha ou mudança técnica no portal", com o que está velho e **desde quando** |
| Sessão derrubada ou token vencido | renova; se o cookie foi invalidado, faz **um** login | `[sessao] renovação recusada (401 sessao_invalida)…` e `login nº 2` | nada muda |
| Conta "preparando" ou encerrada | modo **espera**: consulta a conta a cada ~60 s, sem sair nem gastar logins | `[coletor] modo espera: …`; `[conta] conta liberada de novo: retomando` | modo na Sincronização; os dados continuam visíveis |
| Entrega nova ou mudança de status | o incremental pega no próximo ciclo | `[incremental] N mudança(s)…` | linha destacada; status como o portal manda, com rótulo |
| Ocorrência com data retroativa ou futura | a margem cobre a retroativa; a marca do incremental é limitada pelo relógio do portal | (sem log especial) | histórico atualizado |
| Campo ou tipo novo | grava no bruto, sem quebrar nem rebuscar tudo (hash só dos campos do contrato) | (nenhum: é o comportamento normal) | status e tipos novos aparecem literais. **Já aconteceu:** `canal_venda` e dois tipos de ocorrência novos surgiram em 05/12 |
| Versão da API ou cliente exigido muda | detecta depois de 3 ciclos com as outras rotas saudáveis | `[portal] o portal parece ter mudado na rota …` | faixa vermelha; ajustar `PORTAL_PREFIXO_DADOS`/`PORTAL_CLIENTE` no `.env` e reiniciar o coletor (a sessão está guardada) |
| Coletor ou banco reiniciados | retoma a sessão e a carga do ponto em que parou; o lock é readquirido | `[sessao] sessão salva reaproveitada…`; `[guarda] lock readquirido` | sem perda |
| Mudança sem ocorrência; entrega removida | **pendente até a etapa 9** (reconciliação por varredura e hash; ausente só com varredura completa + 404) | — | — |

## Plano B

- **Acesso ao portal fechado ou fora do ar:** o coletor fica em espera ou com as rotas "falhando", e a interface continua mostrando os dados já sincronizados, com o aviso de frescor. Dizer isso com honestidade.
- **Para mostrar as falhas mesmo assim:** `make falso` (projeto e base separados) e provocar as falhas pelo `/_controle` do portal falso (429, 503, sessão, conta, mudança de versão), dizendo claramente que é o simulador.

## Parte 2: a conversa

- **Em uma frase:** "um coletor que mantém uma réplica fiel do portal num Postgres, sem nunca derrubar a interface quando o portal falha".
- **Como descobri o portal:** bundle do front-end salvo e lido offline; poucas requisições espaçadas; lote de validação de 18 requisições (README).
- **Uso da IA:** planejamento revisado por três modelos (Haiku × Sonnet × Opus) e revisão a cada entrega. Erros da IA que eu peguei ou que as revisões pegaram: "20/20" (eram 16 entregas), paginação crescente que pulava itens, `$$` no `.env`, login com credenciais vazias. Minhas decisões que mudaram o desenho: falha parcial por rota, portal falso, sincronização × domínio, ritmo por demanda, faixa de falha técnica. Fonte: [`jornada.md`](jornada.md).

## Não fazer

- `make zerar` no meio da demo (apaga a sessão e gasta um login).
- Subir um segundo coletor contra o portal real (o lock impede, mas não vale o susto).
- Provocar 429 de propósito ou testar rotas que o front-end do portal não usa.
