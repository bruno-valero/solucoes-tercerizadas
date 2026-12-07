# Como conduzi o problema

> **Rascunho escrito pela IA a partir do [diário](jornada.md), para o candidato revisar com as próprias palavras.** Cada afirmação tem o link da entrada que a sustenta. O diário é o registro completo; esta página é o atalho.

O enunciado avalia "como você investiga, raciocina e encontra soluções" e como conduz a IA: "perceber quando ela erra, testar o resultado e saber explicá-lo" (`desafio.md`, seções 7 e 8). Abaixo, os padrões que se repetem no meu jeito de trabalhar, o que aprendi no caminho e onde a IA errou e como isso foi percebido.

## Seis padrões

**1. Começo pelo que dá para ver sem custo.**
- Antes de tocar no portal, converti o manual de PDF para Markdown, porque ler PDF é caro para a IA ([1](jornada.md#1-ponto-de-partida-só-um-pdf-0412-noite)).
- Vi pelo código-fonte da página (Ctrl+U) que o portal era uma aplicação React e propus mapear as rotas **sem fazer requisições**, lendo o que o navegador já tinha carregado; o bundle ficou salvo no repositório ([3](jornada.md#3-mapear-as-páginas-sem-tocar-no-portal)).
- Quando o login local deu 501, isso provou que nada chegava ao portal real ([4](jornada.md#4-erros-que-o-candidato-percebeu-na-prática)).
- Ao ver as rotas HTTP no bundle, minha primeira intuição foi **um worker observando o portal o tempo todo**, antes de saber que esse motor era o centro do desafio; ele virou o coletor ([5](jornada.md#5-coletar-o-máximo-localmente-num-único-lote)). Lembrei disso só no fim e pedi o registro deixando claro que veio depois ([36](jornada.md#36-a-ideia-do-worker-registrada-depois)).

**2. Penso em falha parcial e no pior caso.**
- "Algumas rotas podem cair e outras não": a IA tratava o portal fora do ar como uma coisa só, e isso virou a saúde por rota ([7](jornada.md#7-ideias-do-candidato-que-mudaram-o-desenho)).
- "Como distinguir uma mudança técnica de uma rota fora do ar?" e "a equipe pode trocar a versão da API ao vivo?" ([21](jornada.md#21-ritmo-por-demanda-mudança-técnica-no-portal-e-sonda-de-versões)).
- Decidi não perguntar à equipe como seria o acesso na demo, e preparar o sistema para o pior caso e para o melhor ([11](jornada.md#11-pouco-contexto-faz-parte-do-teste)).
- Na reta final, a regra para toda correção: **nada pode passar a depender de o portal estar de pé** ([34](jornada.md#34-revisão-geral-e-passada-de-documentação)).
- Se os avaliadores controlam as respostas do portal, o portal também é **porta de ataque**, não só fonte de falhas. Perguntei se um texto malicioso viraria comando no banco, se havia credencial no código e se a aplicação respeitava a LGPD ([38](jornada.md#38-segurança-injeção-pelo-portal-senhas-e-lgpd)).

**3. Não confio numa resposta só, inclusive da IA.**
- Propus revisões por agentes "de olhos frescos", sem o contexto da conversa, comparando modelos ([10](jornada.md#10-revisões-independentes-por-agentes-ideia-do-candidato)), e uma segunda rodada depois das correções ([16](jornada.md#16-segunda-rodada-do-ponto-de-controle-1-e-fechamento)).
- Desconfiei que as skills de DDD fossem feitas para C# e pedi análise antes de usá-las ([9](jornada.md#9-análise-das-skills-de-ddd)).
- Quando a IA apresentou uma análise com cinco correções, mandei três modelos avaliarem **a própria análise** antes de aprovar ([35](jornada.md#35-conformidade-com-o-enunciado-meta-revisão-e-pelo-em-ovo)).

**4. Peço o porquê antes de aprovar.**
- Pedi uma explicação mais clara do hash da reconciliação antes de fechar a etapa ([16](jornada.md#16-segunda-rodada-do-ponto-de-controle-1-e-fechamento)).
- "Consultar o portal a cada 5–10 s não é demais?" virou o ritmo por demanda ([21](jornada.md#21-ritmo-por-demanda-mudança-técnica-no-portal-e-sonda-de-versões)).
- Quando o ritmo dos históricos pareceu baixo, mandei investigar em vez de mexer no limitador ([33](jornada.md#33-o-ritmo-dos-históricos-é-o-teto-do-portal)).

**5. Formalizo depois de entender.**
- Pedi para "matematizar": do grafo de dependências e da máquina de estados saíram as invariantes e a reconciliação com o painel ([7](jornada.md#7-ideias-do-candidato-que-mudaram-o-desenho)).
- Um exemplo meu (frete negativo) revelou uma incoerência no modelo, e pedi uma varredura; daí veio a separação entre sincronização e domínio e o registro de incertezas com regra de decisão ([17](jornada.md#17-sincronização--domínio-registro-de-incertezas-e-reorganização-da-documentação)).
- Diante dos históricos que chegavam invertidos, troquei uma regra de reconhecimento por um princípio: **a ordem é nossa**, ordenamos sempre ([29](jornada.md#29-a-ordem-do-histórico-passa-a-ser-nossa)).

**6. Controlo custo e escopo.**
- Regras para agentes: modelo e esforço proporcionais à tarefa; plano por dependência, nunca por dia ([8](jornada.md#8-regras-do-candidato-para-agentes)); monitorar CPU e memória nos testes ([18](jornada.md#18-início-das-frentes-do-coletor-e-da-interface-revisão-a-cada-entrega)).
- "Não refatorar agora": o ideal era DDD também no front, mas sem parar o plano ([19](jornada.md#19-entrega-da-interface-revisão-e-decisões-que-vieram-dela)).
- No fim, perguntei se as últimas correções propostas eram "pelo em ovo": o painel e as páginas extras eram bônus, e nada daquilo travaria a demo. Decidi não mexer mais no código e priorizar envio, ensaio e fala ([35](jornada.md#35-conformidade-com-o-enunciado-meta-revisão-e-pelo-em-ovo)).

## O que o processo me ensinou

| Antes | Depois | Onde |
|---|---|---|
| O plano da IA paginava por data crescente | Offset em ordem crescente **pula** entregas; o princípio passou a ser ordem decrescente de um campo que só cresce | [10](jornada.md#10-revisões-independentes-por-agentes-ideia-do-candidato) |
| Prisma e Vitest eram minhas preferências | O lock do Postgres pertence a uma conexão e o upsert precisa de condição: SQL puro e `node:test` | [14](jornada.md#14-escolha-de-bibliotecas-e-modelo-formal) |
| Um revisor sugeriu que nos identificássemos com um cabeçalho próprio | O portal exige o cabeçalho do front-end; a honestidade fica no `User-Agent` | [13](jornada.md#13-lote-de-validação-no-portal-real) |
| Um dado estranho (frete negativo) seria "formato inesperado" | Formato errado é sincronização; valor estranho é regra de negócio, de outra camada | [17](jornada.md#17-sincronização--domínio-registro-de-incertezas-e-reorganização-da-documentação) |
| A IA leu o limite do portal como uma janela de 2 a 13 s | É uma cota que se recompõe a ~40 por minuto; os ~0,5 históricos por segundo são o teto do portal | [33](jornada.md#33-o-ritmo-dos-históricos-é-o-teto-do-portal) |
| Revisão independente acha os erros | Os revisores também erram; cada achado é conferido no código antes de virar correção | [34](jornada.md#34-revisão-geral-e-passada-de-documentação), [35](jornada.md#35-conformidade-com-o-enunciado-meta-revisão-e-pelo-em-ovo) |

## Onde a IA errou e como percebi

O README tem uma tabela curta ([Uso da IA](../README.md#uso-da-ia)). Outros casos do diário:
- planejou um cronograma por dia, e eu corrigi para etapas por dependência ([8](jornada.md#8-regras-do-candidato-para-agentes));
- o planejamento estava desproporcional ao prazo, apontado na primeira revisão independente ([10](jornada.md#10-revisões-independentes-por-agentes-ideia-do-candidato));
- o script de validação não parou em dois `500` e gastou um login a mais ([13](jornada.md#13-lote-de-validação-no-portal-real));
- afirmou que abrir uma entrega já buscava o histórico atualizado, premissa de uma decisão minha; era falso, e o Opus pegou na revisão do README ([32](jornada.md#32-readme-final-etapa-12-e-ensaio-do-zero-etapa-13));
- leu o limite do portal como janela e me apresentou uma folga de ritmo que não existia ([33](jornada.md#33-o-ritmo-dos-históricos-é-o-teto-do-portal));
- propôs "subir antes da chamada", contrariando o enunciado, e uma correção no escalonador que criaria bugs; a meta-revisão que pedi pegou os dois ([35](jornada.md#35-conformidade-com-o-enunciado-meta-revisão-e-pelo-em-ovo)).
