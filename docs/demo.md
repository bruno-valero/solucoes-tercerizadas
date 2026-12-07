# Roteiro da demonstração

Parte da etapa 12. A demo tem ~35 min ([`desafio.md`](../desafio.md), seção 6): **parte 1** (~20 min) sobe do zero, mostra a carga inicial e a sincronia enquanto a equipe provoca situações **não anunciadas** no portal; **parte 2** (~15 min) é a conversa sobre a solução e o uso da IA.

**Sumário:** [Antes da chamada](#antes-da-chamada) · [Parte 1](#parte-1-subir-carregar-e-manter-em-dia) · [Em cinco frases](#o-que-acontece-quando-o-portal-falha-em-cinco-frases) · [Falhas](#falhas-o-que-acontece-e-o-que-mostrar) · [Plano B](#plano-b) · [Parte 2](#parte-2-a-conversa) · [Não fazer](#não-fazer)

## Antes da chamada

- **Ensaio** (etapa 13) feito em 06/12: clone limpo, base vazia, build sem cache, contra o portal real (tempos na [tabela de etapas](plano/etapas.md)). Repetir só se o código mudar, longe da hora da demo.
- **Logins:** cada `make zerar` apaga a sessão e gasta um login; o coletor se limita a 5 por hora e o limite real do portal é desconhecido. No máximo um `zerar` por hora, contando os do ensaio.
- **Sequência de comandos:** a do [README](../README.md#subir-do-zero) (`make env`, preencher o `.env`, `make zerar`, `make local`).
- **Tela:** o terminal do `make local` já mostra os logs do coletor (`make logs` reabre se fechar). No navegador: a nossa interface (`http://localhost:3000`, ou a `PORTA_API` do `.env`), a página **Sincronização** dela e o portal real, para comparar lado a lado.
- **Contingência pronta:** `make falso` ensaiado, com a imagem já construída (sem build na hora).
- **Vale conferir, se der (opcional, não é pendência):** depois que uma carga do zero terminar os históricos (~110 min contra o real), abrir o nosso painel ao lado do painel do portal e ver se o **tempo médio de entrega** saiu do amarelo e ficou perto do valor do portal (0,9 dia em 06/12). É o único indicador que depende dos históricos e não pôde ser comparado completo ([diário, entrada 40](jornada.md#40-tempo-médio-do-painel-a-mesma-métrica-mostrada-como-o-portal)). Os demais já foram conferidos iguais ao portal em 07/12.

## Parte 1: subir, carregar e manter em dia

| Momento | O que mostrar | O que dizer |
|---|---|---|
| Subir do zero | `make zerar` e `make local` (21 s no ensaio do zero, build sem cache, com as imagens base já baixadas) | "Uma imagem, quatro serviços: banco, migração, API com a interface, e o coletor, o único que fala com o portal" |
| Login | `[sessao] login nº 1` | "A sessão fica no banco: um reinício não gasta login; o cookie troca a cada renovação e é regravado na hora" |
| Lista completa | `[carga] página x/y…` e `[carga] autoverificação ok: N entregas distintas vistas ≥ total N` | "Paginação por offset em ordem **decrescente** de `criado_em`: uma entrega nova vai para o topo já lido e faz no máximo uma releitura (o upsert absorve), nunca um salto. A autoverificação confere o total" |
| Históricos | `[detalhes] N históricos buscados (x/s); na fila: N; ~T restantes` | "O histórico só vem no detalhe: uma requisição por entrega, no ritmo em que a cota do portal se recompõe (~40 por minuto), com metade dela guardada. No ensaio levou 83 min para 2.280 históricos (~110 min estimados para as 2.613 entregas de 07/12) (~0,5/s; são mais que as 2.201 entregas da lista porque o portal criou entregas durante esses 83 min e as mudanças pedem releitura); mais rápido só passando do limite. Enquanto isso a interface já mostra todas as entregas" |
| Abrir uma entrega durante a carga | "Buscando histórico…" e o histórico aparece em segundos | "Ao abrir, o histórico dela fura a fila" |
| Em dia | `[incremental] N mudança(s): CÓDIGO status → status` e o destaque da linha | "A cada ~10 s com a tela aberta (~30 s sem a tela aberta) pergunto ao portal só o que mudou, com `atualizado_desde`: normalmente uma página. Nesse regime, nunca mais que ~3 abas do próprio portal, que recarrega a lista a cada 30 s ([inferido do bundle](plano/portal.md))" |

## O que acontece quando o portal falha, em cinco frases

1. **Portal pedindo calma** (limite, 429): o coletor desacelera pelo que o portal diz e espera quando ele pede.
2. **Portal fora ou instável** (5xx, lentidão): tenta de novo com espera crescente; a interface continua com os últimos dados e diz o que está velho e desde quando.
3. **Sessão derrubada:** renova; se não der, faz **um** login, sem gastar logins em sequência.
4. **Conta fechada ou em preparação:** espera, consultando a conta a cada minuto, e volta sozinho.
5. **Portal mudou** (campo, tipo, versão): campo e tipo novos não quebram nada; mudança de versão vira um aviso na tela, e o ajuste é uma linha no `.env`.

## Falhas: o que acontece e o que mostrar

"Visto no real" = o portal real já se comportou assim (05 e 06/12); o resto foi testado contra o portal falso.

| Situação | O coletor faz | Log a apontar |
|---|---|---|
| **Limite e cota** | | |
| Cota sendo gasta (visto no real: o `Reset` cresce com o uso) | ritmo = metade da cota ÷ `Reset`; desacelera até a recomposição da cota | `[limite] cota de 40 requisições, ~N s para recompor: ritmo ajustado…` |
| Navegador da equipe gastando a mesma cota | o `Reset` sobe e o coletor cede; com 10% restantes, pausa até a cota encher | `[limite] restam N de 40 na cota: pausa…` |
| 429 (nunca visto no real) | espera `Retry-After`, senão `Reset`, senão backoff; pausa tudo | `[http] 429 em …: aguardando N s` |
| **Indisponibilidade** | | |
| 500 / `503 servico_indisponivel` intermitentes (vistos no real: 16% num período) | retenta com backoff; o histórico volta para a fila | `[saude] lista: ok → falhando (503 servico_indisponivel)` e depois `falhando → ok` |
| Lentidão ou timeout (15 s; 30 s no login) | marca a rota lenta; retenta | `[saude] lista: ok → lenta (N ms)`; `[http] sem resposta em 15 s em …` |
| JSON truncado; 503 em HTML (manutenção) | retenta; se o 5xx trouxer `Retry-After`, pausa tudo pelo tempo pedido (teto 1 h) | `[http] 200 com corpo que não é JSON válido (truncado?)…`; `[http] 503 em HTML (manutenção)…: nova tentativa em N s (Retry-After)` |
| Uma entrega só com detalhe dando 500, o resto em dia | depois de 3 respostas 5xx seguidas com outros detalhes respondendo, conta como falha daquela entrega (com o detalhe inteiro fora, ou com timeout, não conta) | `[detalhes] CÓDIGO: o detalhe falhou 3 vezes seguidas enquanto outros detalhes respondiam…` |
| Rota fora por mais de 60 s | segue com o resto. **Lista fora durante a carga:** a carga espera; **detalhe fora:** só os históricos envelhecem; **painel fora:** nada muda | `[saude] … falhando`, e a faixa "Falha ou mudança técnica no portal" na interface, com o que está velho e desde quando |
| **Sessão e conta** | | |
| Token vencido | renova | `[sessao] token renovado…` |
| Sessão derrubada | renova e repete uma vez; cookie invalidado → **um** login | `[sessao] 401 … renovando a sessão e repetindo uma vez`; `renovação recusada (401 sessao_invalida)`; `login nº 2` |
| Login recusado por limite, ou fora do ar | adia: o limite manda; sem resposta, 60 s dobrando até 15 min. Derrubar a sessão mais de 5 vezes em 1 h leva à espera, de propósito | `[sessao] login recusado por limite…: próximo login só às HH:MM`; `modo espera: login adiado até…` |
| Conta em preparação, encerrada, `acesso_expirado` ou `conta_nao_ativada` | modo **espera**, consulta a cada ~60 s, nunca sai | `[coletor] modo espera: …`; `[conta] conta liberada de novo: retomando` |
| Senha trocada (`credenciais_invalidas`) | modo **parado**: não insiste. Corrigir o `.env` e `docker compose up -d coletor` | `[coletor] modo parado: …` |
| **Dados e evolução** | | |
| Entrega nova ou mudança de status, inclusive muitas de uma vez | o incremental pagina até a marca e enfileira os históricos | `[incremental] N mudança(s) (N nova(s)): …; e mais N` |
| Ocorrência com data retroativa | dentro da margem (5 min): o incremental pega; além dela, a reconciliação (hash da lista e releitura das não finais); numa entrega final, abrir a entrega | `[reconciliacao] CÓDIGO: campos diferentes na lista (hash); histórico na fila` |
| Data no futuro | a marca fica limitada ao relógio do portal | `[incremental] atualizado_em no futuro visto; marca limitada ao relógio do portal` |
| Campo ou tipo novo (visto no real: `canal_venda` e dois tipos de ocorrência) | grava no bruto sem quebrar nem rebuscar tudo | nenhum: é o comportamento normal |
| Valor que o banco não aceita (ex.: caractere nulo num texto) | pula só aquela entrega, com o alerta "Dado recusado pelo banco"; o resto segue | `[gravacao] CÓDIGO: ignorado, o banco recusou o dado…` ou `…o banco recusou o histórico…` |
| Versão da API ou cliente exigido muda | detecta em 1 a 2 min (3 sinais seguidos, com outra rota saudável) | `[portal] o portal parece ter mudado na rota …`; faixa vermelha; ajustar `PORTAL_PREFIXO_DADOS`/`PORTAL_CLIENTE` no `.env` e `docker compose up -d coletor` (um `restart` não relê o `.env`) |
| Descontinuação anunciada (`Deprecation`/`Sunset`) | avisa e segue | `[portal] aviso: o portal anunciou descontinuação…` |
| Coletor reiniciado | reaproveita a sessão e retoma a carga | `[sessao] sessão salva reaproveitada…`; `[carga] retomando a carga inicial no offset N` |
| Banco reiniciado | readquire o lock, sem login (aparece um erro barulhento no log, esperado) | `[guarda] o lock do coletor se perdeu…`; `lock readquirido` |
| Mudança sem ocorrência | a reconciliação compara o hash dos campos do contrato | `[reconciliacao] CÓDIGO: campos diferentes na lista (hash); corrigida` |
| Entrega removida | não vista na varredura completa + 404 do detalhe → marcada ausente (continua na base, com aviso); reaparecendo, a marca some | `[reconciliacao] CÓDIGO ausente no portal (404 do detalhe depois de uma varredura completa)` |
| Contagem diferente do painel | alerta só se a mesma divergência se repetir em 2 varreduras | `[reconciliacao] contagem diferente do painel pela 2ª varredura seguida: …` |

**Para não esperar os 15 min:** o botão "Reconciliar agora" da página Sincronização começa uma varredura (`[reconciliacao] varredura N começando (pedida pela interface ou por um 404 do detalhe)`); ela leva de 1 a 2 min contra o real. Durante a carga inicial a reconciliação não começa (espera a fila de históricos da carga esvaziar): remoção e mudança sem ocorrência só aparecem depois.

## Plano B

- **Portal fechado ou fora:** o coletor fica em espera ou com as rotas falhando; a interface continua mostrando os dados já sincronizados, com o aviso de frescor. Dizer isso com honestidade.
- **Para mostrar as falhas mesmo assim:** `make falso` (projeto e base separados), dizendo que é o simulador, e provocar pelo controle dele:

```bash
F=http://localhost:4010/_controle; J='content-type: application/json'
curl -X POST -H "$J" -d '{"requisicoes":3}' $F/falhas/erro_429              # 429
curl -X POST -H "$J" -d '{"probabilidade":0.3,"duracaoMs":60000}' $F/falhas/servico_indisponivel_503
curl -X POST -H "$J" -d '{}' $F/sessoes/invalidar                            # sessão derrubada
curl -X POST -H "$J" -d '{"liberado":false}' $F/conta                         # conta em preparação (true para voltar)
curl -X POST -H "$J" -d '{}' $F/dados/criar_entrega                           # entrega nova
curl -X POST -H "$J" -d '{"alvo":"lista"}' $F/falhas/cliente_nao_suportado    # mudança técnica
curl -X DELETE $F/falhas                                                     # desliga todas as falhas
```

Os comandos seguem o cabeçalho de `apps/portal-falso/src/controle.ts`: ensaiar antes.

## Parte 2: a conversa

- **Em uma frase:** "um coletor que mantém uma réplica fiel do portal num Postgres, sem nunca derrubar a interface quando o portal falha".
- **Como descobri o portal:** bundle do front-end salvo e lido offline; poucas requisições espaçadas; lote de validação de 18 requisições; sonda de versões (README).
- **Como usei a IA:** eu decidi o desenho e as regras; a IA planejou, e o plano passou por revisões de três modelos (Haiku × Sonnet × Opus). Agentes construíram cada parte em cópias isoladas, e cada entrega foi revisada pelos três antes de seguir. Tudo está no [diário](jornada.md).

Exemplos de erros da IA e como foram percebidos: tabela em [Uso da IA](../README.md#uso-da-ia).

## Não fazer

- `make zerar` no meio da demo (apaga a sessão e gasta um login).
- Subir um segundo coletor contra o portal real (o lock impede, mas não vale o susto).
- Provocar 429 de propósito ou testar rotas que o front-end do portal não usa.
