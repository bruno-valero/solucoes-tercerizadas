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
| Lista | `/` | Código, nota fiscal, destinatário, origem, status, previsão, atualizado em; filtro de status (vem de `/api/status`), busca, ordenação, 20 por página, opção de mostrar ausentes |
| Detalhe | `/?entrega=CODIGO` | Todos os dados da entrega, avisos e o histórico completo em linha do tempo |
| Sincronização | `/#sincronizacao` | Modo do coletor, carga inicial, saúde por rota, fila, contagem local × painel, alertas, contadores |

O estado da navegação vive na URL (sem roteador): voltar do detalhe devolve a mesma página, filtro e busca.

## Decisões

| Decisão | Motivo |
|---|---|
| Atualização automática por `refetchInterval` de 4 s em tudo (lista, detalhe, sincronização, status) | "Tempo próximo ao real" sem WebSocket; o intervalo está em `src/consultas.ts` |
| `placeholderData: keepPreviousData` e página, filtro e busca na URL | A lista não pisca nem perde a posição ao atualizar |
| Linha destacada por 4 s quando o `sincronizado_em` dela muda ou ela entra na página | O avaliador vê a mudança acontecer |
| Rótulos só aqui (`ROTULO_STATUS`); status desconhecido aparece literal, com selo tracejado | O banco guarda o status como o portal envia |
| Ao abrir uma entrega com `historico_pendente`, chama `POST .../atualizar` uma vez e mostra "buscando histórico…" até o histórico chegar pelo polling | Nenhuma entrega aberta na demo fica com o histórico velho. Se o coletor demorar mais de 30 s, a tela diz o modo dele |
| `previsao_entrega` formatada rearranjando o texto `AAAA-MM-DD`, sem `new Date` | Em UTC viraria o dia anterior em -03:00 |
| Datas em `pt-BR` e `America/Sao_Paulo`; "há X s" usa o relógio do servidor (`agora` de `/api/sincronizacao`) | Não depende do relógio do navegador |
| Sem biblioteca de componentes, de CSS ou de roteamento; CSS próprio com tema claro e escuro | Menos dependências; visual próprio, sem copiar o do portal |
| `@rotacerta/contratos` entra pelos subcaminhos `/api` e `/constantes` | O índice do pacote importa `node:crypto` (hash), que não vai para o navegador |

## Estrutura

`src/api.ts` (cliente), `navegacao.ts` (URL), `consultas.ts` (queries e relógio), `formato.ts` (datas, BRL, rótulos), `Lista.tsx`, `Detalhe.tsx`, `Sincronizacao.tsx`, `estilo.css`.
