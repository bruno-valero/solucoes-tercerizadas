# Interface (`apps/web`)

React 19 + Vite + TanStack Query, em português. Só fala com a nossa API (`/api/...`), nunca com o portal. Plano: [`docs/plano/interface.md`](../../docs/plano/interface.md). Os tipos e a validação das respostas vêm de `@rotacerta/contratos/api` (mesmos schemas da API).

## Rodar

```bash
pnpm --filter @rotacerta/api dev                 # API (PORTA_API, padrão 3000)
PORTA_API=3002 pnpm --filter @rotacerta/web dev  # Vite em :5173, com proxy /api -> API
pnpm --filter @rotacerta/web build               # gera dist/, que a API serve
```

## Telas

| Tela | URL | O que mostra |
|---|---|---|
| Painel | `/` | Indicadores, entregas em trânsito por UF, etapas, despachos e entregas dos últimos 14 dias e entregas atualizadas recentemente |
| Entregas | `/entregas` | Lista paginada com busca, filtros, ordenação e opção de incluir ausentes |
| Ocorrências | `/ocorrencias` | Entregas com ocorrência, com o evento mais recente e acesso ao histórico |
| Sincronização | `/sincronizacao` | Alertas, modo do coletor, carga inicial, reconciliação (última varredura, varredura em andamento e botão "Reconciliar agora"), históricos e sua fila, saúde por rota, conferência de contagens e contadores |
| Detalhe | `/entregas?entrega=CODIGO` ou `/ocorrencias?entrega=CODIGO` | Dados da entrega, avisos e histórico completo em linha do tempo |

O estado da navegação vive na URL. Voltar do detalhe devolve a página, os filtros e a busca anteriores. Os links antigos `/#painel`, `/#sincronizacao`, `/?entrega=CODIGO` e links de filtro a partir de `/` continuam válidos.

O cabeçalho mostra um indicador de atenção em todas as telas quando a atualização da lista ou dos históricos pode estar comprometida, ou quando o coletor observa instabilidade no portal. A página de Sincronização apresenta os detalhes por rota.

## Decisões

| Decisão | Motivo |
|---|---|
| Atualização automática por `refetchInterval` de 4 s em tudo (lista, detalhe, sincronização, status) | "Tempo próximo ao real" sem WebSocket; o intervalo está em `src/consultas.ts` |
| `placeholderData: keepPreviousData` e página, filtro e busca na URL | A lista não pisca nem perde a posição ao atualizar |
| Linha destacada por 4 s quando o `sincronizado_em` dela muda ou ela entra na página | O avaliador vê a mudança acontecer |
| Rótulos só aqui (`ROTULO_STATUS`); status desconhecido aparece literal, com selo tracejado | O banco guarda o status como o portal envia |
| Ao abrir uma entrega com `historico_pendente`, chama `POST .../atualizar` e mostra "buscando histórico…" até o histórico chegar pelo polling. Se o pedido falhar, repete no próximo ciclo, no máximo 3 vezes por abertura. Sem pendência, faz um pedido silencioso por abertura | Nenhuma entrega aberta na demo fica com o histórico velho, nem a final com uma ocorrência inserida no meio (que não muda a lista nem o hash) |
| Se o portal falhou para a entrega, a tela diz "nova tentativa às HH:MM:SS (o portal falhou para esta entrega)"; só depois de 30 s sem essa explicação ela cita o modo do coletor | O coletor respeita o backoff do portal; não é culpa dele |
| Linha destacada por 4 s com um prazo por código (sem timers que cancelam remoções); dados provisórios ao trocar de página não geram destaque | O destaque sempre acaba e a página inteira não pisca |
| A caixa de busca só se alinha à URL quando a mudança vem de fora | Não engole o espaço final digitado |
| "Todos (N)" do filtro acompanha "mostrar ausentes"; na Sincronização a linha Total bate com a soma (com "sem status" quando há) | Contagens coerentes com a lista |
| Erros distinguem "API fora do ar", "banco indisponível" (503) e "erro no servidor" | A pessoa sabe onde está o problema |
| `previsao_entrega` formatada rearranjando o texto `AAAA-MM-DD`, sem `new Date` | Em UTC viraria o dia anterior em -03:00 |
| Datas em `pt-BR` e `America/Sao_Paulo`; "há X s" usa o relógio do servidor (`agora` de `/api/sincronizacao`) | Não depende do relógio do navegador |
| Sem biblioteca de componentes, de CSS ou de roteamento; CSS próprio com tema claro e escuro | Menos dependências; visual próprio, sem copiar o do portal |
| `@rotacerta/contratos` entra pelos subcaminhos `/api` e `/constantes` | O índice do pacote importa `node:crypto` (hash), que não vai para o navegador |

## Camadas (alvo de [`interface.md`](../../docs/plano/interface.md))

Só o que foi tocado a partir da faixa de aviso do portal segue o alvo; o resto continua na pasta única e ainda não foi movido.

| Camada | O que está nela |
|---|---|
| `dominio/` | `avisosPortal.ts` (faixa de aviso), `reconciliacao.ts` (fase do pedido, estado do botão, textos, progresso e resumo da varredura), `alertas.ts`, `painel.ts`. Sem React nem HTTP; testadas em `test/` |
| `aplicacao/` | `useFaixasDoPortal.ts`, `usePainel.ts`, `useReconciliacao.ts` (pedir e acompanhar a varredura). `portas.ts` declara a porta `PortaDeReconciliacao`; o caso de uso recebe a porta, não conhece HTTP |
| `adaptadores/` | `api.ts` (cliente HTTP da nossa API, movido da raiz de `src/`) e `portaReconciliacao.ts` (a porta sobre o HTTP). A URL como estado ainda está em `navegacao.ts`, na raiz |
| `apresentacao/` | Componentes React sem regra de negócio, inclusive `Sincronizacao.tsx` (movida da raiz) e `ReconciliacaoDaSincronizacao.tsx`. Ela liga a porta ao adaptador HTTP (a "raiz de composição" é a própria página; não há injeção por contexto) |

Ainda fora das camadas: `consultas.ts` (queries compartilhadas e relógio), `Lista.tsx`, `Detalhe.tsx`, `logica.ts`, `formato.ts`, `componentes.tsx`.

### Reconciliação

Bloco na página Sincronização. O botão **Reconciliar agora** chama `POST /api/reconciliar`; a resposta já atualiza o cache da sincronização ("Pedido enviado; o coletor começa no próximo passo.") e o polling de 4 s acompanha o resto: pedido pendente, etapa e progresso da varredura, conclusão ("o último pedido foi atendido"). O acompanhamento vem só do estado do servidor, então recarregar a página ou abrir outra aba mostra o mesmo. O botão fica desligado enquanto o clique está a caminho, o pedido está pendente, há varredura em andamento ou a carga inicial não terminou (a varredura só vem depois dela). Se o pedido ficar mais de 90 s sem ser atendido, a mensagem explica que a varredura tem a menor prioridade. Os tooltips usam o padrão existente (`AjudaDaSincronizacao`).

A faixa de aviso aparece abaixo do topo em todas as telas, sempre com o título "Falha ou mudança técnica no portal", e some quando o alerta é resolvido ou a rota volta a `ok`. A regra (`dominio/avisosPortal.ts`) segue `docs/modelo/rotas.md` ("Rota fora"):

| Aviso | Cor | Consequência dita |
|---|---|---|
| `mudanca_no_portal` | vermelha | dados possivelmente velhos desde a hora do alerta |
| Falha da `lista` | vermelha | mudanças e entregas novas não chegam; lista desatualizada desde o último sucesso |
| Falha do `detalhe` | amarela | históricos de entregas que mudaram incompletos; status e demais campos seguem pela lista |
| `login` e `renovar` juntas | vermelha | se a sessão expirar, a sincronização para |
| Só uma delas | amarela | a outra serve de alternativa |
| Falha da `conta` | amarela | estado da conta não confirmado |
| Falha do `painel` | sem faixa | só afeta a conferência de contagens (fica na página Sincronização) |
| `portal_descontinuacao` | amarela | planejar a adaptação |

No máximo uma faixa por rota: a mudança técnica vence a falha da mesma rota.

## Não verificado

Celular e telas estreitas, e o tema claro, **não foram verificados** (só o tema escuro, no Chrome headless); a exceção é o bloco Reconciliação, visto em 390 px de largura e no tema claro. O layout usa grades flexíveis, mas não há garantia de que seja responsivo. O botão "Reconciliar agora" foi exercitado no navegador headless contra um banco semeado e com o estado da varredura simulado por SQL, e não neste teste de interface. Contra o coletor real, foi exercitado pela API (`POST /api/reconciliar`) em 06/12, na validação da etapa 9 ([jornada 31](../../docs/jornada.md#31-etapa-9-no-portal-real-e-fechamento-da-etapa-8)).

## Testes

`pnpm --filter @rotacerta/web test`: regras puras de `src/logica.ts` e `formato.ts` (destaque, caixa de busca, repetição do pedido, mensagens de espera e de erro), `dominio/avisosPortal.ts` e `dominio/reconciliacao.ts`. Não há teste de componente nem de navegador.

## Estrutura

`src/adaptadores/api.ts` (cliente), `navegacao.ts` (URL), `consultas.ts` (queries e relógio), `formato.ts` (datas, BRL, rótulos), `logica.ts` (regras puras testadas), `Lista.tsx`, `Detalhe.tsx`, `apresentacao/Sincronizacao.tsx`, `estilo.css`.
