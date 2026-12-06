# Domínio e fronteiras (DDD estratégico)

Etapa 11 do plano: extra, não bloqueia nada. Feito com o método da skill *rules-to-bounded-contexts* (analisada antes do uso: é conceitual, sem linguagem; ver `jornada.md`, entrada 9), numa passada leve, sobre as regras de [`desafio.md`](../desafio.md), [`plano/sincronizacao.md`](plano/sincronizacao.md), [`plano/dados.md`](plano/dados.md), [`plano/interface.md`](plano/interface.md) e [`modelo/invariantes.md`](modelo/invariantes.md).

## Para que serve

- **Defender a arquitetura com um vocabulário preciso:** por que o coletor é separado da API, por que o status é gravado literalmente (conformista), por que há validação, hash e `formato_inesperado` (camada anticorrupção), por que a sincronização não julga os dados (fronteira entre a réplica e o negócio).
- **Dizer onde investir:** o subdomínio core é onde ficaram as revisões dos três modelos, os testes de cenário e o cuidado com falhas.
- **Evitar ambiguidades que já viraram bug:** "atualizada", "vista" e "sincronizada" são três coisas diferentes (a falta dessa distinção quase quebrou o destaque de mudanças na interface).
- **Guiar o código:** fronteiras entre pacotes e o alvo em camadas do front-end.

## Linguagem compartilhada

| Termo | Sentido |
|---|---|
| **Entrega** | Identificada pelo `codigo_rastreio` (uma linha por código). No portal é um envio; na réplica é o envio mais o bruto, o hash e o frescor |
| **Status** | No portal, a situação operacional. Na sincronização, um valor **literal e opaco**, copiado como veio. Na consulta, ganha um **rótulo** (só na tela). A palavra muda de sentido ao cruzar as fronteiras |
| **Ocorrência / histórico** | Um evento do histórico. A lista traz só a última; o detalhe traz o histórico completo |
| **Atualizada · vista · sincronizada** | `atualizado_em` vem do portal (horário de negócio); `visto_em` é a última leitura do coletor; `sincronizado_em` é a última alteração **visível** gravada na réplica |
| **Histórico pendente** | O histórico guardado ainda não corresponde à última ocorrência ou ao `atualizado_em` da lista |
| **Falha ou mudança técnica** | Falha: uma rota indisponível de forma persistente. Mudança: o portal responde, mas o nosso jeito de pedir deixou de valer |

## Subdomínios (o problema)

| Subdomínio | Classificação | Por quê |
|---|---|---|
| **Sincronização das entregas** (manter uma réplica fiel e atualizada, mesmo com falhas) | **core** | É o que o desafio avalia ao vivo; se for medíocre, a solução falha (dados diferentes do portal, histórico com lacunas, portal sobrecarregado) |
| **Consulta das entregas** (lista, detalhe, painel, acompanhamento da sincronização) | apoio | Necessária e específica, mas convencional |
| **Operação logística** (transporte, status, ocorrências) | externo | Pertence à RotaCerta; o app só a observa pelo portal |
| **Acesso ao portal** (sessão, limite, versão) | integração externa | Protocolo de um produto de terceiro: vira camada anticorrupção **dentro** da sincronização, não contexto próprio |

**Decisão C1 (resolvida pelo candidato): a sincronização é core ou infraestrutura?** A entrada 7 da jornada a chama de core; a entrada 17, de infraestrutura. As duas valem, de **perspectivas diferentes**, porque o core depende do sistema que se constrói e do seu valor:
- **neste app**, cujo valor é a réplica fiel, a sincronização é o **core**;
- **para entender o negócio do portal** (as entidades de lá), a sincronização é um meio, um detalhe técnico, e o core é a operação logística. É a perspectiva da futura análise de domínio (abaixo).

Daí a regra que vale nos dois casos: **em relação ao negócio logístico, a sincronização copia e não julga**. Frete negativo e transição estranha ficam fora dela.

## Bounded contexts (a solução)

| Contexto | Subdomínio | Predicados que sustentam a fronteira |
|---|---|---|
| **Sincronização** (`apps/coletor`, `packages/banco`, `packages/contratos/portal.ts`) | core + acesso ao portal (ACL) | **S1:** invariantes próprias de fidelidade (I1–I4, I7, I8, I10, I11) que nada mais pode violar; **S2:** "status" é literal aqui e rótulo na consulta; **S4:** operado por um processo autônomo, não pelo usuário |
| **Consulta** (`apps/api`, `apps/web`, `packages/contratos/api.ts`) | apoio | **S2:** rótulos, contagens "como o painel do portal"; **S5:** fala com a sincronização só por contrato (o schema do banco, a fila e o sinal de atividade). Contexto com um único agregado próprio: mantido por S2 e S5 |

O **painel de indicadores** da interface foi **fundido** na Consulta como projeção de leitura (F1–F4: o desafio diz que os indicadores "se calculam a partir das entregas"; não há decisão nem dono próprios). A futura **análise de domínio** (julgar os dados) seria um terceiro contexto, conformista com a réplica: `não determinado`, porque o desafio não traz regras de negócio para ela. Nele, o core seria a operação logística, e a sincronização, só o fornecedor dos dados (C1).

## Mapa de contextos

```mermaid
flowchart LR
    P["Portal RotaCerta<br/>(operação logística, externo)"] -->|"Conformist no significado<br/>+ ACL no protocolo e no formato"| S["Sincronização<br/>(core)"]
    S -->|"Cliente/Fornecedor<br/>lê: réplica, estado, saúde, alertas<br/>envia: pedido de histórico, sinal de atividade"| C["Consulta<br/>(apoio)"]
    S -.->|"Conformist (futuro, não determinado)"| D["Análise de domínio"]
```

| Aresta | Contratos |
|---|---|
| Portal → Sincronização | `GET /v2/entregas` e `/v2/entregas/{codigo}`, `/conta/estado`, `/v2/painel/resumo`, `/auth/*`; schemas Zod tolerantes; o hash dos campos do contrato |
| Sincronização → Consulta | O schema do banco (migrações) como linguagem publicada: `entregas`, `ocorrencias`, `estado_coletor`, `saude_rotas` e `alertas` (leitura); `fila_detalhes` (comando: pedir histórico); `atividade_interface` (sinal: interface aberta) |

## Agregados

| Contexto | Agregado (raiz) | Entidades e valores | Invariantes (regra) |
|---|---|---|---|
| Sincronização | **Entrega** (`codigo_rastreio`) | Ocorrência (entidade, `seq`); destinatário, origem, carga e bruto da lista (valores) | I1–I4, I7, I8, I11; histórico substituído por inteiro na mesma transação; bruto só da lista; `sincronizado_em` só com mudança visível |
| Sincronização | **Pedido de histórico** (código, na fila) | prioridade, versão, tentativas | dedupe por código; a prioridade só sobe; conclui só se a versão não mudou; `esgotada` reabre com um pedido novo |
| Sincronização (ACL) | **Sessão do portal** (linha única) | cookie, token, bloqueio | o cookie novo é gravado a cada renovação; espaçamento mínimo entre logins, persistido |
| Sincronização | **Progresso** (linha única) | modo, fase A, marca, varredura | identidade do portal fixa; marca limitada pelo relógio do portal; I10 (etapa 9) |
| Sincronização | **Saúde da rota** (rota) e **Alerta** (chave) | estado, falhas, evidência | um alerta aberto por chave; mudança técnica só se persistente |
| Consulta | **Atividade da interface** (linha única) | `ativa_em` | gravada no máximo a cada 5 s |

Os "eventos" cruzam a fronteira **como estado no banco**, lido por polling, não por um barramento: entrega alterada (`sincronizado_em`), histórico pendente ou atualizado, modo do coletor, rota degradada, mudança técnica detectada.

## Casos de uso que cruzam fronteiras

| Caso de uso | Origem → destino | Mecanismo |
|---|---|---|
| Pedir o histórico de uma entrega aberta | Consulta → Sincronização | linha de prioridade 0 em `fila_detalhes` |
| Acelerar o incremental com a interface aberta | Consulta → Sincronização | `atividade_interface.ativa_em` |
| Destacar mudanças e mostrar faixas de falha ou mudança técnica | Sincronização → Consulta | `sincronizado_em`, `saude_rotas`, `alertas` |

Os demais (carga inicial, incremental, busca de históricos, sessão, reconciliação; lista, detalhe, painel) ficam dentro de um só contexto.

## O que o modelo pede ao código

- **Front-end:** as regras de exibição (rótulos e ordem de status) ainda estão em `formato.ts`, e a lista e o detalhe orquestram chamadas à API. Ao mexer nesses fluxos, levar para as camadas `dominio/`, `aplicacao/`, `adaptadores/`, `apresentacao/` ([`plano/interface.md`](plano/interface.md)).
- ~~**Reconciliação** (I10 e a varredura por hash)~~: feita na etapa 9 e validada no real em 06/12.
- ~~**Documentação:** "a sincronização é infraestrutura em relação ao negócio logístico" (C1)~~: feito em `modelo/invariantes.md` e `plano/dados.md`.
- **Pendência:** a análise de domínio (`não determinado`).
