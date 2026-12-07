# Etapas

Cada etapa começa quando a anterior termina; não há agenda por dia. Regra de tempo: a etapa 13 precisa acontecer **com folga antes do fim do acesso** (terça 08/12 07:00).

**Estado atual.** Etapas 1 a 13 concluídas; a etapa 9 foi validada contra o portal real em 06/12 ([diário, entrada 31](../jornada.md#31-etapa-9-no-portal-real-e-fechamento-da-etapa-8)) e o ensaio (13) rodou do zero na mesma madrugada. A 14 (envio) fica para depois, por decisão do candidato.

## Antes do plano

Leitura do manual e transcrição para `desafio.md`; login e exploração mínima do portal; bundle do front-end salvo em `bundle/` e analisado (rotas, chamadas de API, autenticação, erros, enums); uma primeira coleta somente leitura em `amostras-api/`; schemas Zod de todas as rotas, validados contra as amostras e com testes negativos.

## Sequência

| # | Etapa | Depende de | Estado |
|---|---|---|---|
| 1 | Repositório Git com checagem de segredos, privado em `bruno-valero/solucoes-tercerizadas`; README vivo; diário | — | ✅ |
| 2 | Lote de validação no portal ([relatório](../../amostras-api/validacao/README.md)) | 1 | ✅ |
| 2b | Bibliotecas e forma de subir o projeto, revisadas por Haiku × Sonnet × Opus ([`arquitetura.md`](arquitetura.md)) | 2 | ✅ |
| 3 | Esqueleto andante: Compose (Postgres, `migrar`, `api`, `coletor` vazios), imagem única, Makefile | 2b | ✅ |
| 4 | Modelo formal ([`../modelo/`](../modelo/README.md)) | 2 | ✅ |
| 4b | **Schema do banco** (migração SQL inicial): contrato entre coletor e API | 4 | ✅ |
| 5 | Portal falso, com gerador de volume e falhas injetáveis | 2 | ✅ |
| 5b | Correções do ponto de controle 1, nova revisão dos três modelos e ajustes finais | 3, 4b, 5 | ✅ |
| 6 | **Núcleo do coletor**, em duas entregas (Opus, esforço alto). **6a:** teste de integração do `packages/banco`, **guardas de partida** ([`sincronizacao.md`](sincronizacao.md)), cliente HTTP com limitador, timeout e 429/5xx/503, sessão persistida e modo de espera. **6b:** fase A, fila de detalhes, incremental e gravação, junto com a etapa 7. Verifica só as invariantes de **sincronização**. Para cada item do [registro de incertezas](../modelo/incertezas.md) com regra 2, implementar a defesa | 5b | 6a e 6b integradas e revisadas |
| 7 | **Testes de cenário** no portal falso, na entrega 6b: com mutações concorrentes durante a carga (atualização, remoção, empate, data retroativa, data futura, mudança sem ocorrência, 429, 503, sessão derrubada, conta em espera), conferir a fidelidade da base (I11). O aceite das correções exige três baterias completas consecutivas sem falhas | 6a | ✅ Validada |
| 8 | **Primeira corrida completa contra o portal real**, planejada com `MODO_COLETOR=repouso`: medir o que o [registro de incertezas](../modelo/incertezas.md) marca com a regra 3 (duração da carga, latência, atraso de visibilidade, como a cota do limite se recompõe); reconciliação em **modo observação**; reler ~10 entregas após ~30 min. Atualizar o registro | 7 | ✅ Feita na prática pelo candidato com `make local` ([jornada 28](../jornada.md#28-trabalho-da-ia-em-paralelo-ao-codex-portal-falso-docker-isolado-ddd-modelo-com-dados-reais-roteiro-da-demo-e-plano-da-etapa-9)): limite, atraso e falhas reais medidos (o funcionamento da cota só foi entendido em 06/12, [jornada 33](../jornada.md#33-o-ritmo-dos-históricos-é-o-teto-do-portal)). A observação e a releitura foram absorvidas pela etapa 9, que relê e compara o hash de todas as entregas. A duração da carga do zero fica para o ensaio (13) |
| 9 | Reconciliação completa; ajustes a partir das medições ([plano](../plans/09-reconciliacao.md)) | 8 | ✅ Implementada, revisada (Haiku × Sonnet × Opus, uma rodada) e validada no real: 2.198 entregas, 0 divergências, painel confere ([jornada 30](../jornada.md#30-etapa-9-implementada-decisões-fora-do-plano-revisão-e-correções) e [31](../jornada.md#31-etapa-9-no-portal-real-e-fechamento-da-etapa-8)) |
| 10 | API e interface ([`interface.md`](interface.md)), Sonnet com esforço alto | 3 (paralelo a 6–9, com dados de desenvolvimento) | ✅ revisada (uma rodada) |
| 10a | **Complemento da etapa 10, por solicitação do candidato:** consulta da sincronização por entrega e painel próprio ([`interface.md`](interface.md#complemento-da-etapa-10)) | 10 | ✅ Implementada e validada. Revisão Sol e Terra |
| 11 | DDD estratégico em 1 página (`docs/dominio.md`) — **extra**, não bloqueia nada. Lugar natural da análise de domínio | 4 | ✅ Revisado com a skill de bounded contexts; C1 resolvida ([jornada 28](../jornada.md#28-trabalho-da-ia-em-paralelo-ao-codex-portal-falso-docker-isolado-ddd-modelo-com-dados-reais-roteiro-da-demo-e-plano-da-etapa-9)) |
| 12 | README (com a seção **"como descobri o funcionamento do portal"**, vinda de `jornada.md`, e as hipóteses da regra 4), `.env.example`, roteiro da demo (o que mostrar para cada falha provável, quais linhas de log apontar, o que dizer enquanto a fase B corre) | 9, 10 | ✅ Revisado (Haiku × Sonnet × Opus; segunda rodada do Opus por 3 achados importantes) |
| 13 | **Ensaio final contra o portal real**: clone limpo em outra pasta, base vazia, **build do zero cronometrado** | 12 | ✅ 06/12: subida em 21 s (build sem cache 13 s, imagens base já baixadas); 1 login; lista de 2.201 em 1 min; 2.280 históricos em 83 min (~0,5/s); primeira varredura em 2 min 7 s, painel confere; nenhum alerta. Ensaio curto com o código final (07/12): subida em 23 s, 1 login, 2.613 entregas em 1 min 13 s, nenhum alerta |
| 14 | **Envio preliminar**; correções; envio final até terça 11:00 | 13 | ✅ Enviado pelo candidato em 07/12 (repositório público); reenviar o mesmo link depois da última mudança, antes do prazo ([jornada 41](../jornada.md#41-envio-do-repositório-e-repositório-público)) |

## Revisão independente a cada entrega

Ao fim de cada entrega, o código é revisado por três agentes (Haiku × Sonnet × Opus), sem o contexto da conversa, com o mesmo prompt e com a lista do que já foi verificado no Docker; as conclusões são comparadas antes de seguir. **Segunda rodada**, depois das correções, só quando a primeira encontra problemas importantes (decisão do candidato; ver `docs/jornada.md`, entrada 18).
1. Onda 1 (etapas 3, 4b e 5): **fechado** após duas rodadas (ponto de controle 1).
2. Coletor, entrega 6a: a fundação (sessão, limitador, guardas). Erros aqui gastam logins ou provocam 429.
3. Coletor, entrega 6b com os testes de cenário (etapa 7): **a mais importante**; os revisores avaliam o código junto com a evidência.
4. API e interface (etapa 10).
5. Revisão geral do projeto (06/12, depois da etapa 13): 1 crítico e 3 importantes corrigidos, com testes; a segunda rodada do Opus aprovou com ressalvas, que foram tratadas ([jornada 34](../jornada.md#34-revisão-geral-e-passada-de-documentação)).

## Orçamento de cargas completas no portal real

- 1 na etapa 8;
- no máximo 1 repetição depois das correções;
- 1 no ensaio (etapa 13);
- a da demo.

## Se o tempo apertar

**Caminho mínimo**, nesta ordem:
1. Esqueleto do Compose (feito).
2. Coletor com escalonador, limitador, sessão persistida, modo de espera, fase A com autoverificação e fila de detalhes.
3. Incremental com margem.
4. API de lista e detalhe.
5. Interface com atualização automática e busca de detalhe sob demanda.
6. Reconciliação por contagem.
7. README honesto.

**Depois do caminho mínimo**, por prioridade: reconciliação por hash (varredura completa; a função de hash já existe), busca, página Sincronização completa, falhas avançadas no portal falso, DDD e análise de domínio.

## Decisões pendentes do candidato

Levantadas no ensaio de 06/12 ([diário, entrada 32](../jornada.md#32-readme-final-etapa-12-e-ensaio-do-zero-etapa-13)):
- ~~**Demo e tempo da carga**~~: resolvida pelo enunciado (seção 6: a demo sobe **do zero, com a base vazia**), [diário, entrada 35](../jornada.md#35-conformidade-com-o-enunciado-meta-revisão-e-pelo-em-ovo). Os históricos levam ~83 min (~110 min com as 2.613 entregas de 07/12) e a parte 1 tem ~20 min: a demo mostra a lista completa em ~1 min, os históricos chegando, e abrir uma entrega busca o dela na hora.
- ~~**Ritmo dos históricos**~~: resolvida em 06/12 ([diário, entrada 33](../jornada.md#33-o-ritmo-dos-históricos-é-o-teto-do-portal)). O teto de ~1,5/s era uma premissa errada; ~0,5/s é a recomposição da cota do portal, e o limitador fica como está.

## Decisões do candidato

- **Não perguntar à equipe** como a demo acessa o portal depois que o acesso fecha. Lidar com pouca informação faz parte da avaliação, e o manual recusa dúvidas sobre o portal "porque descobrir isso é o desafio". O sistema é preparado para os dois casos:
  - **melhor caso:** acesso reaberto, sincronização normal;
  - **pior caso:** modo de espera com dados já sincronizados, retomada automática e contingência com o portal falso, documentada com honestidade no README.
- **Repositório:** privado no GitHub do candidato durante o desenvolvimento e publicado depois. Se continuar privado no envio, dar acesso de leitura ao usuário que a equipe informar. **Publicado pelo candidato em 07/12, no envio.**
- **`bundle/` no repositório:** vai. *Ressalva dos três revisores da Rev. 3:* publicar o front-end do parceiro num repositório **público** pode contrariar "trate o portal como parceiro real". Reavaliar antes de tornar o repositório público.
- **Nome do candidato nas amostras:** mantido.
- **Documentação dividida em pastas** (`docs/plano/`, `docs/modelo/`), com um índice por pasta: cada leitor abre só o que precisa.
