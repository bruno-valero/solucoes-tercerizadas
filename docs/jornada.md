# Diário da jornada

Registro cronológico de como o raciocínio evoluiu e de como foi a interação entre o candidato e a IA (Claude Code). Cada marco segue o formato:
- **Pedido:** o que o candidato pediu;
- **O que aconteceu:** o que a IA fez;
- **Correções:** o que errou ou foi corrigido, e como se percebeu.

Escrito à medida que acontece. Os marcos 1 a 12 foram registrados no fim da fase de planejamento, a partir da conversa, antes do primeiro commit.

---

## 1. Ponto de partida: só um PDF (04/12, noite)

- **Repositório vazio**, só com o manual do candidato em PDF. A IA leu o PDF e gerou um `CLAUDE.md` com os requisitos.
- **Pedido do candidato:** converter o PDF para Markdown, porque ler PDF custa caro para a IA (cada página vira imagem). Isso virou o `desafio.md`.

## 2. Primeiro contato com o portal

- O candidato passou login e senha e pediu para a IA entrar no portal e entender do que se tratava.
- **A IA percebeu que é uma SPA React** e descobriu a API lendo o bundle JavaScript, em vez de clicar em tudo. Com isso entendeu a autenticação por JWT de ~4 min, renovada por cookie de 8 h, e encontrou os cabeçalhos de limite (20 requisições por janela de ~3–5 s).
- **Cuidado desde o início:** poucas requisições e espaçadas, porque o manual diz que a equipe observa o tráfego.

## 3. Mapear as páginas sem tocar no portal

- **Ideia do candidato:** descobrir o que cada página pede à API "sem fazer requisições", olhando o que o navegador carrega. Ele percebeu pelo Ctrl+U que era React (`<div id="root">`) e sugeriu dois agentes em paralelo, com cuidado para não derrubar o portal.
- **A IA argumentou que um agente bastava:** o bundle salvo já continha as rotas, as chamadas e o visual, então a análise podia ser offline, com zero tráfego. O candidato pediu para salvar o bundle no repositório, para não depender de baixá-lo de novo.

## 4. Erros que o candidato percebeu na prática

- **O `index.html` salvo não abria a página.** A IA tinha salvo o JS no lugar errado: o HTML aponta para `/assets/...`. Além disso, módulos ES não carregam via `file://`. Correção: espelhar os caminhos do site e servir por HTTP.
- **A porta 8000 estava ocupada** (`Address already in use`). Correção: usar a 8080.
- **O login local deu 501:** o servidor estático não aceita POST. O candidato colou o que viu no F12, e a IA explicou que isso **provava** que nada chegava ao portal real.

## 5. Coletar o máximo localmente, num único lote

- **Pedido do candidato:** baixar CSS e o que mais fosse útil, de uma vez, para não ser bloqueado.
- **A IA planejou offline antes de pedir qualquer coisa.** Descobriu que os tipos de ocorrência **não estão no bundle**, então só amostras de entregas devolvidas, canceladas e com ocorrência os revelariam. Descobriu também que **o login tem limite próprio**, então reusou o cookie em vez de logar de novo.
- Resultado: 12 requisições espaçadas, nenhum 429, amostras salvas com segredos redigidos, mais o CSS e as fontes.
- **Ideia do candidato: um worker observando o portal.** *(Acrescentado em 06/12, depois do fim do trabalho, a pedido do candidato; ver a [entrada 36](#36-a-ideia-do-worker-registrada-depois).)* Logo depois de pedir o CSS e o bundle, quando a análise das rotas HTTP começou, o candidato percebeu: se os dados vêm por essas rotas, vai ser preciso **alguma coisa observando o portal o tempo todo**. A ideia foi um worker lendo o portal continuamente. Foi a primeira intuição dele, antes de saber que esse motor era o centro do desafio. Ela virou o **coletor**: um processo separado da API, o único que fala com o portal, que mantém a base igual a ele.

## 6. Tipagem com Zod

- O candidato escolheu **TypeScript em tudo**, com Zod, para ter uma tipagem só. A alternativa era a stack deles (Python/FastAPI).
- Schemas de todas as rotas, cada campo marcado como **observado** (resposta real) ou **inferido** (bundle). Política: campo novo não quebra, formato errado reprova.
- **Testes negativos:** a IA mostrou que o validador também *reprova* casos ruins, porque um validador que só aprova não prova nada.

## 7. Ideias do candidato que mudaram o desenho

- **Cache e feedback de "pode estar desatualizado".** A IA ajustou a ideia: o próprio banco é o cache, e um checkpoint substitui a retentativa da mesma requisição.
- **Falha parcial:** o candidato apontou que **algumas rotas podem cair e outras não**. A IA tratava "portal fora do ar" como uma coisa só. Isso virou saúde por rota e frescor por entrega.
- **Portal falso:** a IA ajustou "capturar todas as respostas" (~1.750 requisições observadas) para um **simulador**.
- **Matematizar (grafos):** do grafo de dependências, da proveniência dos dados e da máquina de estados saíram invariantes, a reconciliação com o painel e a regra de monotonicidade. Antes disso, a IA só tinha a tabela de falhas, implícita.
- **DDD:** o insight foi que o domínio central (core) é a **sincronização**, não a logística, com o portal como externo via ACL e Conformist.

## 8. Regras do candidato para agentes

- Nunca usar o Fable sem ordem direta, porque é o que mais gasta.
- Modelo e esforço proporcionais à tarefa, sempre na versão mais recente.
- Planos são **sequências de etapas por dependência**, nunca agenda por dias. A IA tinha feito um cronograma por dia e foi corrigida.

## 9. Análise das skills de DDD

- O candidato suspeitou que as skills eram feitas para C# e pediu análise antes do uso.
- **Resultado:** são conceituais e não citam nenhuma linguagem. O estilo é o DDD "clássico" (Aggregate Roots e rastreabilidade formal), o que pede adaptação para TS: núcleo funcional com funções puras, não classes. A decisão foi usar só a primeira skill, numa passada leve.

## 10. Revisões independentes por agentes (ideia do candidato)

O candidato propôs revisar o plano com agentes "de olhos frescos", sem o contexto da conversa, e comparar modelos.

| Rodada | Revisores | Principais achados |
|---|---|---|
| Rev. 1 | Sonnet | O acesso fecha antes da demo; faltavam as etapas de entrega; detectar remoções; o cookie pode rotacionar; **o planejamento estava desproporcional ao prazo** |
| Rev. 2 | Sonnet × Opus | **Opus achou um bug de lógica da IA:** paginar por offset em ordem crescente de `atualizado_em` **pula itens**, porque uma entrega atualizada vai para o fim e as seguintes recuam uma posição. Sonnet: `historico_ate`, roteiro da demo, imagem Docker única |
| Rev. 3 | Haiku × Sonnet × Opus | **Haiku achou um erro factual da IA:** "20/20 amostras" eram 16 entregas distintas (contava repetições). Também propôs o incremental em ordem decrescente. Sonnet: detalhe sob demanda pela interface. Opus: `atualizado_em` é horário de negócio; marca limitada pelo relógio do portal |

- **Comparação de modelos:** na Rev. 3, o Haiku, o mais barato, fez a revisão mais incisiva, embora tenha gastado mais tokens. Os três convergiram nos riscos principais.
- **Como a IA tratou as revisões:** verificou nas amostras cada fato que pôde verificar antes de aceitar. Assim confirmou que `atualizado_em` é igual à última ocorrência e que o 78 × 77 era só diferença de horário de captura. Também rejeitou o que contrariava decisões do candidato, como os marcos por dia.
- **Síntese:** o **princípio único de paginação**, "offset em ordem *decrescente* de um campo que só cresce": movimentos vão para o topo já lido e geram só duplicatas, nunca saltos.

## 11. Pouco contexto faz parte do teste

- A IA sugeriu perguntar à equipe como a demo acessaria o portal depois que os dados fecham.
- **O candidato decidiu não perguntar:** resolver com pouca informação faz parte da avaliação. O sistema será preparado para o pior caso (modo de espera, dados já sincronizados, retomada automática, contingência com o portal falso) e para o melhor.

## 12. Início da execução

- **Plano final:** Revisão 4, em `docs/plano.md`, com 14 etapas por dependência.
- **Estratégia de execução:** a IA orquestra. Tarefas que dependem do contexto da conversa ou de credenciais ficam com ela; tarefas de código bem especificadas vão para agentes em worktrees isoladas, seguindo as regras de modelo.
- **Ideia do candidato antes de executar:** criar já o **README como documento vivo**, para não reconstruir tudo no fim, e prever `docs/plans/` para planos por etapa, formando uma linha do tempo dos planejamentos, só se for necessário.
- Repositório Git criado, com checagem de segredos antes do primeiro commit, e publicado como **privado** no GitHub do candidato.

## 13. Lote de validação no portal real

- **O portal recusou o cabeçalho próprio.** Seguindo a sugestão de um revisor, a IA tentou se identificar com `X-RC-Client: rotacerta-sync/0.1`. O portal respondeu `400 cliente_nao_suportado` até no login. Esse virou o primeiro achado: o cabeçalho do front-end é obrigatório, e a honestidade fica no `User-Agent`.
- **Erro da IA:** o script parava só em 429 e 503 e **não parou em dois `500`**. Também não guardou o cookie rotacionado, o que custou **um login a mais**. Correção: parar em qualquer 5xx, retentar uma vez com espera e salvar o cookie a cada renovação.
- **Diagnóstico com cuidado:** depois de 90 s de pausa, uma sonda de 4 requisições mostrou que **a renovação invalida o cookie anterior** e que **o 500 era intermitente**, uma instabilidade real como o manual avisa.
- **Resultados:**
  - ordenações decrescentes confirmadas;
  - `atualizado_desde` é inclusivo e aceita vários formatos;
  - `por_pagina` é **recortado em silêncio para 50**;
  - um segundo login não derruba o primeiro;
  - **o limite mudou de 20 para 40 por janela**, prova de que o portal evolui.
- **Dados reais corrigiram os revisores:** a "aceleração" 20 → 138 → 402 por dia era o histórico gerado na criação da conta. O ritmo real foi de +27 entregas em ~2 h, e a estimativa para a demo caiu de 5–8 mil para ~2,5–3 mil.
- **Regras novas do candidato:**
  - a IA acompanha as decisões e **pergunta antes de gravar** na jornada e no plano (registrado no `CLAUDE.md`);
  - resultados de investigação ganham um **relatório em Markdown**, não só JSON (`amostras-api/validacao/README.md`).

## 14. Escolha de bibliotecas e modelo formal

- **Propostas do candidato:**
  - **Prisma** como ORM, cuidando das migrações;
  - **Vitest** nos testes;
  - **Makefile** com `make local` subindo tudo;
  - revisão das duas propostas (a da IA e a dele) pelos **três modelos** (Haiku × Sonnet × Opus).
- **Resultado da revisão:**
  - **Prisma: rejeição unânime.**
    - O `pg_advisory_lock` pertence a uma conexão, e o pool do Prisma não garante a mesma.
    - O upsert dele não aceita condição.
    - O SQL ficaria escondido justamente nos três pontos centrais (lock, upsert e histórico).
    - Há risco no build do zero. O Haiku notou que o Node não remove tipos de `.ts` dentro de `node_modules`.
  - **Makefile: aprovação unânime**, como atalho fino sobre o Compose, com o comando equivalente no README.
  - **Testes: divergência.** Haiku e Opus preferiram `node:test`; o Sonnet aceitou o Vitest por ser a preferência do candidato.
  - Desta vez, o Sonnet foi o mais rápido e econômico, e o Opus o mais detalhado (ex.: `sql.reserve()` no postgres.js para o lock).
- **Decisões do candidato:**
  - **SQL puro com postgres.js**, sem Prisma;
  - **`node:test`**;
  - **Makefile**.
- **Decisão do candidato sobre o processo:** a IA propôs não fazer mais uma rodada de análise sobre as bibliotecas, porque o retorno estava caindo, e passar a usar os três modelos como **revisão independente de código em cada ponto de controle**. O candidato aceitou.
- **Nova regra do candidato para o registro:** as decisões dele vão para a jornada sem a IA perguntar, agrupadas numa entrada; as decisões e achados da IA continuam pedindo autorização. A regra foi escrita no `CLAUDE.md` sem redundância, reescrevendo o item que já existia.
- **Modelo formal (`docs/modelo.md`):**
  - máquina de estados;
  - grafo de dependência entre rotas;
  - proveniência das informações;
  - invariantes I1–I11;
  - o princípio de paginação com o contraexemplo;
  - o modelo de carga com números medidos.
- **Achados da IA ao escrever o modelo:**
  - as amostras do lote de validação elevaram a base para **62 entregas distintas, cobrindo os 8 status**, e todas as hipóteses se mantiveram;
  - apareceu um **tipo de ocorrência novo, `nova_tentativa`** (leva a `em_rota_entrega`). O schema o aceitou sem quebrar, como foi projetado, e ele entrou na lista de tipos conhecidos.

## 15. Onda 1 e ponto de controle 1

- **Decisão do candidato:** o repositório deve ter o nome da pasta. A IA **renomeou** o repositório já criado (`rotacerta-sync` → `solucoes-tercerizadas`) em vez de criar um segundo. Assim o histórico foi preservado, sem duas cópias, e o endereço antigo redireciona.
- **Onda 1, com dois agentes em paralelo em cópias isoladas** (worktrees):
  - **esqueleto** (Sonnet, esforço médio): Compose, migrador, apps vazios e Makefile; sobe do zero em ~23 s;
  - **portal falso** (Sonnet, esforço alto): 100 testes, com o **front-end original do portal** funcionando contra ele num Chrome headless.
- **Em paralelo, a IA escreveu o schema do banco.**
- **Achados da IA na integração:**
  - **Conflito no lockfile**, esperado com dois agentes instalando pacotes: resolvido regenerando o arquivo com o pnpm, sem edição manual.
  - **O primeiro teste do schema "não aplicou nada".** O Docker reaproveitou a imagem que o agente construiu antes de o schema existir; reconstruir resolveu.
  - **O encaixe entre os agentes funcionou no Docker:** o falso recusa o cliente errado e recorta a página para 50.
- **Ideia do candidato:** revisar o ponto de controle com os **três modelos** (Haiku × Sonnet × Opus), como fora feito com o plano.
- **O que eles encontraram:**
  - **Bloqueadores da demo (consenso dos três):**
    - o primeiro `make do-zero` podia falhar, porque o healthcheck pelo socket Unix liberava o banco antes da hora;
    - o `make falso` enviaria as credenciais reais ao falso e usaria **a mesma base** do real. De volta ao real, isso faria o coletor pedir ~1.800 códigos inexistentes, ou seja, **enumerar códigos**;
    - o banco, com a sessão do portal dentro, estava exposto na rede local.
  - **Achados únicos:**
    - **Opus:** o hash da lista nunca bateria com o do detalhe, o que geraria pedidos infinitos; datas simples apareceriam **um dia antes**; no relógio manual do falso, a janela do limite não andaria.
    - **Haiku:** o prazo do cookie se renova sozinho no falso; os testes da raiz encontrariam as cópias dos agentes.
    - **Sonnet:** alertas sem deduplicação; uma **contradição no `CLAUDE.md`** (dizia "não persistir sessões", enquanto o manual diz "não é preciso").
  - **Engano dos revisores:** o Haiku e o Sonnet afirmaram que "o schema nunca rodou". A IA já o tinha testado no Docker, mas eles não podiam rodar Docker e não sabiam disso.
- **Correções A a D, feitas pela IA (A, B, D) e por um agente (C):**
  - healthcheck por TCP e migrador com novas tentativas e checksum;
  - contingência em projeto e base separados, com credenciais próprias;
  - portas só em `127.0.0.1`;
  - schema revisado;
  - datas como texto;
  - `CLAUDE.md` corrigido.

  **Verificado:** subida do zero com base vazia em 27 s; data `"2026-12-07"` sem deslocamento; migração editada é bloqueada; credenciais vazias são recusadas antes de qualquer requisição.
- **Erro da IA:** ela removeu as cópias de trabalho dos agentes logo depois de integrá-las (limpeza correta), e isso **impediu retomar o agente do portal falso**, que tinha o código no contexto. Foi preciso um agente novo. Lição: só remover uma cópia de trabalho quando o agente não for mais necessário.
- **Segunda ideia do candidato:** depois das correções, **lançar de novo a revisão** dos três modelos sobre o resultado, antes de seguir para o coletor.

## 16. Segunda rodada do ponto de controle 1 e fechamento

- **Segunda rodada (ideia do candidato, entrada 15):** os três revisores conferiram as correções A–D.
  - **Veredito unânime:** pode fechar depois de pequenos ajustes; nada bloqueia o coletor.
  - **Itens confirmados:** Haiku e Sonnet confirmaram 9 de 10; Opus, 8 de 10. Os parciais eram credenciais e portas.

  | | Achado mais forte |
  |---|---|
  | Haiku | Comentários do portal falso diziam "**observado**" sobre o que nunca vimos (o real nunca mandou um 429) |
  | Sonnet | Um campo novo no portal **mudaria o hash de todas as ~3 mil entregas**, e a reconciliação pediria ~3 mil detalhes (6–10 min de tráfego) diante da equipe |
  | Opus | **Erro da IA** no `.env.example`, testado: a orientação de usar `$$` quebrava a senha no `make dev`, porque o Node não converte `$$`. Também: a base da contingência ficava com dados velhos quando o falso reiniciava |

  **Divergência:** o Haiku sugeriu uma migração nova `0002`; o Sonnet, editar a `0001`. A IA seguiu o Sonnet: a `0001` só tinha sido aplicada na base local, que é zerada, e o schema num arquivo só é mais fácil de defender.
- **Pedido do candidato antes de aprovar:** uma explicação mais clara do hash da reconciliação. Ele aprovou o fechamento depois dela.
- **Fechamento, feito pela IA:**
  - **Hash da reconciliação:** cobre só os campos do contrato, com chaves ordenadas (`hashEntregaLista`, com teste). Campos desconhecidos ficam só no JSON bruto, e o bruto vem sempre da lista.
  - **Credenciais:** regra estrita que recusa vazio, `""` e espaços; vale também no `make dev`. A API e o migrador no host não recebem mais a senha. A contingência usa um **arquivo de sobreposição** do Compose, então as credenciais reais não chegam ao coletor do falso nem por engano. O `.env.example` orienta usar só aspas simples.
  - **Contingência sempre do zero**, com healthcheck do falso.
  - **Banco:** `CHECK`s de coerência; `bigint` lido como número; o migrador falha se uma migração aplicada sumir; `.gitattributes` fixa o fim de linha dos `.sql`.
  - **Decisão da IA:** a proposta falava em "não negatividade", mas a IA pôs `CHECK`s **só no que o nosso código escreve**. O banco só saberia recusar a gravação de um dado estranho do portal, e a entrega ficaria velha ou se perderia.
- **Fechamento, feito pelo agente do falso**, retomado com o contexto porque a cópia de trabalho foi mantida (lição da entrada 15):
  - "observado" só onde há amostra;
  - mutação silenciosa só em campos corrigíveis, nunca em `criado_em`;
  - o link de envio fora do log.
- **Verificado com a base zerada:**
  - 170 testes passam e o typecheck também;
  - os `CHECK`s recusam o incoerente e aceitam dado estranho do portal;
  - o migrador recusa uma migração fantasma;
  - a contingência sobe com volume próprio, e o coletor dela recebe `demo`, não as credenciais reais.
- **Achados da IA nesta etapa:**
  - os testes do falso **provaram as ressalvas do princípio de paginação**, agora registradas em `docs/modelo.md`;
  - em `-atualizado_em`, uma entrega que muda durante a leitura falta naquela passada e é pega no ciclo seguinte;
  - com empates instáveis houve saltos em 3 de 5 sementes. Por isso a autoverificação e a reconciliação não são opcionais.
- **Ponto de controle 1 fechado.** Próximo passo: a etapa 6, o núcleo do coletor, que abre com o teste de integração do banco e as guardas de partida.
- **Erro da IA, notado por ela mesma ao explicar o fluxo ao candidato:** ela tinha dito, e escrito no schema, no plano e nesta entrada, que um frete negativo seria "marcado como formato inesperado pela validação". É falso: o schema exige só um número, e −10 é um número. A marca vale para quebra de **formato** (tipo errado, data fora do padrão), não para um valor estranho num formato válido. Os três textos foram corrigidos.

## 17. Sincronização × domínio, registro de incertezas e reorganização da documentação

Quatro ideias do candidato, cada uma com a conclusão e o motivo.

1. **Anomalias pertencem ao domínio, não à sincronização.**
   - **Contexto:** a IA sugeriu alertar sobre valores negativos.
   - **Ideia:** o candidato recusou. A sincronização é **infraestrutura**: o banco é a cópia do portal e grava o que o portal manda. Decidir o que é "errado" (frete negativo, transição estranha) é **regra de negócio**, de uma camada de domínio.
   - **Conclusão:** a IA concordou e levou a ideia adiante. As invariantes foram divididas em dois grupos (`docs/modelo/invariantes.md`):
     - **sincronização (S):** "a nossa cópia está igual ao portal?" (I1–I4, I7, I8, I10, I11). Viram verificações no coletor;
     - **domínio (D):** "o que o portal mandou faz sentido?" (I5, I6, I9, a máquina de estados, valores estranhos). O coletor não as usa nem alerta sobre elas. Ficam como conhecimento do negócio e, se houver tempo, viram uma análise separada que só lê o banco.
   - **Por quê:** misturar julgamento de negócio na cópia a tornaria menos fiel. Além disso, o coletor fica mais simples, e a separação é defensável com o vocabulário de DDD (infraestrutura × domínio).
2. **O que não foi observado é tratado de forma explícita?**
   - **Pergunta do candidato:** há pendências e hipóteses no modelo. Elas foram marcadas para depois? São irrelevantes? Existe uma regra de decisão?
   - **Resposta honesta da IA:** cada hipótese tinha a sua defesa, caso a caso, e o plano tinha uma lista curta de pendências. Mas **não havia registro consolidado nem regra explícita**, e por isso um "PENDENTE" ficou desatualizado no código sem ninguém notar.
   - **Conclusão:** foi criado o **registro de incertezas** (`docs/modelo/incertezas.md`), com 15 itens e a origem, o impacto, a regra e o estado de cada um. A regra de decisão tem cinco passos:
     1. se a sincronização não depende da hipótese, registrar a defesa;
     2. se depende, construir uma defesa para os dois casos e testá-la no falso;
     3. se a defesa tem um parâmetro, medi-lo na etapa 8;
     4. se só dá para confirmar provocando o portal, não confirmar e documentar;
     5. se não afeta nenhum requisito, descartar.

     As etapas 6 e 8 passaram a apontar para o registro.
   - **Por quê:** a pergunta "e se a hipótese for falsa?" passa a ter resposta escrita para cada item, o que é exatamente o que a equipe pode testar ao vivo.
3. **Auditoria de toda a documentação** (menos a jornada), em busca de redundâncias e contradições.
   - **Origem:** o candidato percebeu que uma observação dele tinha revelado uma incoerência (o exemplo do frete) e pediu a varredura.
   - **Conclusão:** a IA encontrou cerca de 20 problemas.
     - **Contradições:**
       - a margem do incremental seria calibrada "na etapa 7", mas o atraso de visibilidade só pode ser medido no portal real, na etapa 8;
       - "a máquina de estados gera alertas" (plano, modelo e um comentário do schema) contra a decisão do item 1;
       - "reconciliação por hash" aparecia como extra, embora fosse a etapa 9 e a função já existisse.
     - **Fatos desatualizados:**
       - o README dizia "20 requisições por janela" (hoje são 40) e "`modelo.md` (próxima etapa)", e não mencionava o lote de validação;
       - o plano dizia "~23 requisições até agora";
       - o plano deixava para depois a "política com o navegador" e o uso de `atualizado_desde`, ambos já validados;
       - o `CLAUDE.md` descrevia como "planejados" pacotes que já existem.
     - **Inferências apresentadas como fatos:** o limite de login e os estados da conta vêm do bundle, não de uma resposta real.
     - **Redundâncias:**
       - os fatos das amostras e o princípio de paginação estavam ao mesmo tempo no plano e no modelo;
       - "o que já foi feito" repetia o estado das etapas;
       - a seção de documentação listava episódios da jornada já registrados.

     Tudo foi corrigido, e cada informação ficou num lugar só, com links entre os arquivos.
   - **Por quê:** num documento lido por pessoas e por agentes, uma informação repetida acaba divergindo, e o agente não tem como saber qual das versões vale.
4. **Dividir os documentos longos em pastas.**
   - **Ideia do candidato:** cada arquivo que tende a crescer vira uma pasta com o mesmo nome, e o conteúdo é dividido em partes coerentes. Assim, um agente lê só o que precisa, em vez do arquivo inteiro.
   - **Análise da IA, com base nas diretrizes publicadas:**
     - **Anthropic, boas práticas de skills:** dividir ao se aproximar de 500 linhas; índice no topo de arquivos com mais de 100 linhas; organizar por assunto "para não carregar contexto irrelevante"; referências a um nível de profundidade do índice, porque um agente pode ler só o começo de arquivos citados indiretamente.
     - **Anthropic, engenharia de contexto:** o contexto é um recurso finito, e a precisão cai à medida que ele cresce ("context rot").
     - **OpenAI, "harness engineering":** um arquivo de instruções gigante "falha de formas previsíveis". O arquivo principal deve ser um índice curto, e o conhecimento deve ficar numa pasta `docs/` estruturada.
   - **Conclusão:** dividir o plano e o modelo, mas não a jornada nem o `desafio.md`.
     - **O plano** (264 linhas, ~28 KB) misturava conteúdos com ciclos de vida diferentes: fatos estáveis do portal, decisões que crescem e o estado das etapas, que muda sempre. Os próximos agentes precisam de fatias diferentes: o do coletor usa sincronização e dados; o da interface usa interface e dados.
     - **O modelo** ia crescer com o registro de incertezas, que muda a cada medição.
     - **A jornada** é cronológica e só recebe acréscimos; agentes raramente precisam dela.
     - **O `desafio.md`** é a transcrição fiel do manual.

     **Resultado:**
     - `docs/plano/` com 7 arquivos (índice, `etapas`, `portal`, `arquitetura`, `sincronizacao`, `dados`, `interface`);
     - `docs/modelo/` com 7 arquivos (índice, `estados`, `rotas`, `invariantes`, `paginacao`, `carga`, `incertezas`);
     - todos com menos de 70 linhas, cada pasta com um `README.md` de índice e "leia quando", e referências a um nível;
     - o `CLAUDE.md` orienta abrir o índice e depois só o arquivo necessário.
   - **Por quê:** menos contexto por leitura e um lugar óbvio para cada informação nova. O custo é ter mais arquivos e links, conferidos por script (0 quebrados).

5. **As diretrizes viram hábito.**
   - **Decisão do candidato:** depois de ver as diretrizes da Anthropic e da OpenAI confirmarem a ideia das pastas, ele pediu que elas fossem para o `CLAUDE.md` como prática permanente, não só para esta reorganização.
   - **Conclusão:** o `CLAUDE.md` ganhou a seção "Documentation practice", com as fontes. Ela pede:
     - menos de 500 linhas por arquivo, virando pasta com índice ao se aproximar do limite;
     - sumário acima de 100 linhas;
     - índice a um nível de profundidade, com "leia quando";
     - nomes por assunto;
     - cada informação num lugar só;
     - origem marcada em cada afirmação sobre o portal, com as incertezas no registro;
     - conferência de linhas e links depois de cada mudança.
   - **Por quê:** o `CLAUDE.md` é carregado em toda sessão. O que está nele é seguido sempre, por qualquer agente, sem depender de alguém lembrar.

## 18. Início das frentes do coletor e da interface; revisão a cada entrega

- **Decisão do candidato:** executar as duas frentes em paralelo, cada uma num agente isolado: o núcleo do coletor (Opus, esforço alto, em duas entregas) e a API com a interface (Sonnet, esforço alto).
- **Ideia do candidato:** ao fim de **cada entrega**, lançar os três revisores (Haiku × Sonnet × Opus), como nos pontos de controle anteriores, e não só ao fim de cada ponto de controle.
- **Análise da IA:** a ideia faz sentido, com dois ajustes.
  - **Revisar a primeira entrega do coletor** (banco, guardas, cliente HTTP, limitador, sessão) é o ganho maior. É a fundação: um erro na rotação do cookie ou no limitador gasta logins ou provoca 429 diante da equipe, e corrigir enquanto o agente ainda tem o contexto, antes que a segunda entrega se apoie nisso, é mais barato.
  - **Ajuste 1:** a segunda entrega do coletor inclui os testes de cenário (etapa 7). Assim os revisores avaliam o código **junto com a evidência** de que ele funciona sob falhas.
  - **Ajuste 2:** a segunda rodada de revisão, depois das correções, só acontece quando a primeira encontra problemas importantes. No ponto de controle 1, a segunda rodada só confirmou ajustes pequenos, e cada rodada custa cerca de 500 mil tokens.
  - **Resultado:** três revisões, uma por entrega:
    1. coletor, parte 1;
    2. coletor, parte 2, com os cenários (o antigo ponto de controle 2);
    3. API e interface (o antigo ponto de controle 3).

    Os revisores recebem o que já foi verificado no Docker, para não repetirem o engano do ponto de controle 1 ("o schema nunca rodou").
- **Decisão do candidato: monitorar CPU e memória durante os testes.** Pode haver agentes testando em paralelo, ou um único teste muito custoso. Quem roda testes, builds ou simulações longas verifica a memória e a carga antes e durante a execução e, se preciso, pausa ou reduz os recursos, para não travar nem desligar a máquina.
  - **Conclusão:** virou regra no `CLAUDE.md`, com limites concretos para a máquina (8 núcleos, 16 GB, dividida com containers de outros projetos):
    - pausar e reduzir abaixo de ~2 GB de memória disponível ou com carga sustentada acima de ~12;
    - reduzir significa testes com concorrência menor, menos volume no portal falso e nada de builds simultâneos;
    - parar os próprios processos e containers ociosos, sem mexer nos dos outros;
    - todo prompt de agente que envolva testes inclui a regra, e o agente informa os picos observados.
  - **Por quê:** quando a ideia chegou, a carga estava em 13,7, porque um build Docker coincidiu com os testes do agente do coletor. A regra foi repassada a esse agente na hora, e o banco da frente da interface, já ociosa, foi parado.

## 19. Entrega da interface, revisão e decisões que vieram dela

- **Entrega da etapa 10** (Sonnet, esforço alto, cerca de 19 min):
  - API com lista, detalhe, pedido de histórico, status e sincronização;
  - interface com lista, detalhe e página "Sincronização";
  - um script de dados de desenvolvimento.

  **Verificação:** 29 testes de API com banco e verificação no Chrome headless feitas pelo agente; na integração, a IA verificou a imagem Docker, que o agente não tinha testado. **Ficaram sem verificação:** tema claro, celular e API fora do ar.
- **Revisão (Haiku × Sonnet × Opus, esforço médio):** veredito unânime de seguir após ajustes, sem bloqueador. As 9 decisões do agente foram aprovadas, com ressalvas.
  - **Achados em comum:**
    - destaque de linha que nunca some;
    - a busca engole o espaço final;
    - um alerta gravado num formato inesperado derruba a página "Sincronização";
    - segredos em texto livre passariam para a tela;
    - o pedido de atualização sem limite e aceito de qualquer site;
    - contagens incoerentes.
  - **Achado de contrato (Sonnet e Opus):** ninguém tinha definido quando o coletor atualiza `sincronizado_em`, a coluna em que a interface se baseia para destacar mudanças.
  - **Divergência:** o Haiku queria que o pedido da interface furasse a espera de uma entrega cuja busca falhou; o Opus achava defensável manter a espera. **Decisão da IA:** manter a espera, porque insistir depois de o portal falhar seria comportamento de mau cliente, e mostrar na tela "nova tentativa às HH:MM:SS".
- **Decisão do candidato: `sincronizado_em` muda só quando algo visível muda** (o hash da lista, o histórico ou os avisos). Uma releitura sem mudança atualiza só `visto_em`. Isso foi registrado no schema e em `docs/plano/sincronizacao.md` e vira teste do coletor na entrega 6b.
- **Decisão do candidato: sem segunda rodada de revisão** para esta entrega. As correções são localizadas e testáveis, e a IA verifica o resultado.
- **Achado da IA na integração:** os testes de banco da API exigiam um banco já migrado, enquanto os do coletor criam um banco temporário próprio. Com uma única `DATABASE_URL_TESTE`, 26 testes da API eram cancelados. A correção foi pedida ao agente da interface, junto com as da revisão.
- **Pergunta do candidato: a interface segue DDD?**
  - **Análise da IA:** não. Ela já separa parte do que o DDD separaria: o cliente HTTP (`api.ts`; nenhum componente chama `fetch`), as consultas e a navegação. Mas:
    - está tudo numa pasta só;
    - não há portas explícitas;
    - as regras de domínio de exibição (rótulos, ordem e reconhecimento de status) estão misturadas com a formatação em `formato.ts`;
    - há lógica de aplicação dentro dos componentes: a detecção de mudanças na lista e quando pedir o histórico no detalhe.
  - **Decisão do candidato:** o ideal é DDD também no front, mas **não parar o plano para refatorar**, porque custaria tokens e tempo sem mudar o comportamento. A arquitetura alvo foi registrada em `docs/plano/interface.md`: camadas de domínio, aplicação, adaptadores e apresentação. Cada mudança nova no front já a segue e move o que tocar.
- **O candidato notou que a revisão da entrega 6a não tinha sido lançada.** A IA estava ciente: ela integrava e verificava a 6a no Docker antes, para entregar aos revisores a lista do que já estava comprovado. Os três revisores foram lançados logo depois.
- **Cuidado da IA antes de testar o coletor no Docker:** os projetos real e falso usam a mesma imagem. Reconstruí-la para a contingência faria o coletor do projeto real (que reinicia sozinho) rodar o código novo com as credenciais reais. Por isso o projeto real foi parado antes.

  **No falso:** o coletor fez login, tratou o 429 com espera, perdeu a sessão e fez um novo login, entrou no modo de espera e retomou sozinho cerca de 75 s depois de a conta ser liberada.

## 20. Revisão da entrega 6a, interrupção pelo limite da API e o reinício do Postgres

- **Entrega 6a** (Opus, esforço alto, cerca de 29 min): guardas de partida, cliente HTTP com limitador, sessão persistida e modo de espera, com 42 testes novos. Antes de testar no Docker, a IA parou o projeto real (ver entrada 19). No falso, o coletor fez login, tratou o 429, refez a sessão derrubada e entrou e saiu do modo de espera.
- **Revisão (Haiku × Sonnet × Opus, esforço alto):** veredito unânime de seguir após ajustes, sem bloqueador.
  - **Elogio dos três:** o tratamento do cookie, que o portal troca a cada renovação (gravado assim que os cabeçalhos chegam, relido a cada tentativa, uma renovação por vez).
  - **Achados em comum, todos na sessão e todos com o risco de gastar logins à toa diante da equipe:**
    - falha de rede ou 5xx no login consumia o orçamento: 5 logins em cerca de 1 min, e cerca de 1 h de espera;
    - a renovação apagava um cookie válido com qualquer erro diferente de 200 e 403;
    - o login era decidido pelo status HTTP, cujo valor no portal real é hipótese, em vez de pelo código do erro;
    - o orçamento não sobrevivia a um reinício.
  - **Achados únicos:**
    - **Haiku:** um coletor no modo `parado` segurava a trava e bloqueava o coletor correto para sempre.
    - **Sonnet:** o modo gravado no banco ficava velho na partida.
    - **Opus:** a pausa do 429 só era aplicada depois de liberar a fila.
  - **Conclusão:** 21 correções. A principal é um **espaçamento mínimo entre logins** (60 s, dobrando a cada falha) gravado no banco, que resolve dois achados de uma vez sem mudar o schema.
- **Decisão do candidato: sem segunda rodada separada para a 6a.** A revisão da 6b olha o coletor inteiro e confere também estas correções.
- **Interrupção pelo limite de uso da API:** no meio das correções, a conta atingiu o limite de 5 horas e o agente parou com 11 arquivos alterados e sem commit. Nada se perdeu: o trabalho ficou na cópia de trabalho isolada e o agente manteve o contexto. Quando o limite renovou, a IA o retomou com uma mensagem dizendo onde ele tinha parado. **Lição:** a partir da 6b, o agente faz commits intermediários a cada parte que passa nos testes.
- **Achado do agente, fora da lista da revisão:** ao refazer o teste de "trava perdida", ele descobriu que, com o driver do Postgres usado, a queda da conexão que guarda a trava faz a consulta seguinte lançar um erro que encerra o processo. **Um simples reinício do Postgres derrubaria o coletor.**
  - **Correção:** a trava foi para uma conexão própria, que se reconecta sozinha, e um tratamento estreito ignora só esse erro do driver, registrando-o no log. Qualquer outra exceção derruba o processo, para o Docker reiniciá-lo.
  - **Verificado pela IA no Docker:** o Postgres foi reiniciado com o coletor rodando. O coletor registrou "o lock se perdeu", readquiriu a trava e continuou sem cair e sem novo login. Também foram verificados o prazo de encerramento de 40 s e o `docker stop` limpo.
  - **Para a revisão da 6b:** o tratamento que ignora um erro específico é defensável, mas delicado.
- **Estado:** 285 testes passam. A entrega 6b, com os testes de cenário da etapa 7, começou com o mesmo agente.

## 21. Ritmo por demanda, mudança técnica no portal e sonda de versões

- **Pergunta do candidato: consultar o portal a cada 5–10 s não é demais?**
  - **A IA foi ao bundle, offline:** o próprio front-end do portal recarrega a lista, o detalhe e o painel a cada **30 s**. Os 5–10 s do plano equivaliam a 3 a 6 abas abertas. São poucas requisições (cerca de 1% do limite), mas podiam chamar a atenção de quem observa o tráfego.
  - **Ideia do candidato:** atualização **por demanda**. Quando a interface consulta a nossa API, o coletor faz uma atualização geral, respeitando um intervalo mínimo; a API responde na hora com o que já tem, e a próxima leitura traz o dado novo.
  - **Análise da IA:** a parte de responder na hora já é como a arquitetura funciona, porque a interface sempre lê o nosso banco. Havia dois riscos:
    - só por demanda, a base ficaria parada com a tela fechada, e o desafio pede que ela se mantenha atualizada sozinha, com os logs mostrando o coletor;
    - a nossa interface consulta a API a cada 4 s, então uma aba aberta seria demanda contínua.
  - **Decisão: ritmo adaptativo**, que junta as duas ideias:
    - **~30 s em repouso**, como uma aba do portal;
    - **~10 s** com a interface aberta (sinal gravado pela API numa tabela própria, `atividade_interface`, e lido pelo coletor) ou com mudanças nos últimos ~2 min;
    - **nunca menos de 10 s** entre ciclos.
  - **Por quê:** "nunca mais que ~3 abas do próprio portal" é fácil de defender, e a base continua viva sem ninguém na tela.
- **Pergunta do candidato: existe v1 ou v3? A equipe poderia mudar a versão da API ao vivo?**
  - **A IA esclareceu** que a proibição de usar rotas fora do front-end era uma interpretação do plano, não do enunciado. O enunciado proíbe explorar vulnerabilidades e pede um bom cliente.
  - **Decisão do candidato:** investigar.
  - **Resultado** (sonda mínima de 3 requisições):
    - `/v1/entregas` e `/v3/entregas` respondem 404;
    - **rota inexistente tem assinatura própria:** `{"detail": "Not Found"}`, sem cabeçalhos de limite, diferente do envelope de erro da aplicação (`{"erro", "mensagem"}`);
    - não há cabeçalhos de versão nem de descontinuação.
- **Ideia do candidato: alerta de mudança técnica.** Se o portal mudar algo estrutural, isso deve ser gravado no banco e aparecer na interface, avisando que os dados podem estar desatualizados.
  - **Pergunta do candidato:** como distinguir isso de "rota fora do ar"?
  - **Resposta da IA:** não comparando valores, que mudam o tempo todo, mas pela **forma** da resposta e pelo **tipo** de falha.
    - **Indisponibilidade:** ninguém responde, ou a infraestrutura responde (rede, timeout, 5xx, 503 em HTML, 429). Passa sozinha e já é tratada como saúde da rota.
    - **Mudança técnica:** a aplicação responde, rápida e em JSON, dizendo que o nosso jeito de pedir não vale mais (`400 cliente_nao_suportado`, `{"detail": "Not Found"}` numa rota que já funcionou, estrutura errada), **de forma persistente** (3 ciclos em ≥ 1 min, com outras rotas saudáveis).
  - A sonda forneceu justamente a assinatura de "rota removida".
  - **Conclusão:**
    - alerta `mudanca_no_portal` com a evidência;
    - faixa em todas as telas;
    - prefixo da versão e `X-RC-Client` configuráveis por variável de ambiente;
    - nova linha no registro de incertezas.

    A detecção diz "provável", não "certeza", e a faixa pede estudo.
- **Erro da IA:** a primeira execução da sonda enviou um login com credenciais **vazias**, porque o `.env` local não tinha `RC_LOGIN`/`RC_SENHA` e o script não conferia isso. O portal respondeu `401 credenciais_invalidas`, e uma tentativa de login foi gasta. Era o caso exato que o coletor e o Makefile já recusam; o script da IA não o recusava.
  - **Correção:** o script recusa credenciais vazias antes de qualquer requisição.
  - **Defeito cosmético junto:** com a senha vazia, a redação de segredos inseriu `<REDIGIDO>` entre cada caractere do arquivo salvo, que foi regenerado.
  - **Lição:** todo script que fala com o portal real passa pelas mesmas guardas do coletor.

## 22. Perguntas do candidato sobre o coletor e a faixa de falha técnica

Perguntas e sugestões do candidato nesta fase, com a resposta e o que mudou por causa delas.

- **"O coletor está corrigindo coisas da 6a ou implementando a 6b?"**
  - **Resposta:** as duas coisas, em sequência, com o mesmo agente. A IA conferiu a cópia de trabalho e confirmou que as mudanças eram só correções da revisão: só arquivos já existentes, nada de fase A nem de incremental.
  - **Ordem:** 6a construída, revisada, corrigida, verificada no Docker, e só então a 6b começou.
  - **Conclusão:** a IA tinha apresentado as duas coisas na mesma mensagem, o que confundiu. A ordem foi explicada.
- **"Qual é o objetivo do coletor? É exigência do enunciado ou decisão nossa?"**
  - **Resposta:** exigência. O enunciado manda construir três partes: coletor, base e interface (`desafio.md`, passo 4). Ele também lista o que o coletor deve fazer: autenticar e manter a sessão, primeira carga, manter-se atualizado sem baixar tudo, evitar duplicidade, guardar o histórico, aguentar falhas.
  - **Decisão nossa é o "como":** serviço separado, uma requisição por vez, sessão no banco, carga em duas fases, fila de históricos e modo de espera.
- **"Como o coletor sabe que algo mudou? Não deveria dar refresh na rota específica a cada pedido?"**
  - **Resposta:** o portal não avisa ninguém, então só consultando. Há três mecanismos:
    - o incremental, que pergunta "o que mudou desde a última vez" com `atualizado_desde`, numa requisição só;
    - o pedido da interface por **uma** entrega, que já é o "refresh da rota específica";
    - a reconciliação, para mudanças que não avançam `atualizado_em`.
  - **Atualizar o detalhe a cada abertura,** mesmo sem sinal de mudança, foi descartado: não descobre mudanças e gasta requisições.
- **"As entregas são as únicas coisas que ficam desatualizadas?"**
  - **Resposta:** são os únicos **dados** que o desafio manda guardar. O coletor também acompanha o estado da conta, o limite lido dos cabeçalhos, a sessão, as entregas removidas e as contagens do painel, porque isso muda o comportamento dele.
- **Briefing do front-end, a pedido do candidato:**
  - as três telas: lista, detalhe e "Sincronização";
  - a interface só lê o nosso banco;
  - o histórico é pedido sob demanda;
  - status literal, com rótulo só na tela;
  - o estado: pronta e revisada, testada com dados de desenvolvimento.
- **Sugestão do candidato: a faixa também deve cobrir falha técnica, não só mudança técnica.**
  - **Motivo:** uma rota pode dar 500 sozinha, por exemplo numa arquitetura com uma função por rota, enquanto as outras funcionam. Isso também deixa dados velhos.
  - **Conclusão:** a faixa passou a se chamar "**Falha ou mudança técnica no portal**" e inclui a **falha persistente de uma rota** (rota em `falhando` há mais de 60 s).
    - **Conteúdo:** a consequência daquela rota, tirada do grafo de rotas do modelo formal, e o "desatualizado desde" com o horário do último sucesso dela. A lista fora deixa tudo velho; o detalhe fora deixa só os históricos.
    - **Implementação:** sai da saúde por rota que o coletor já grava, sem mudança no coletor. Foi pedida ao agente da interface.
  - **Por quê:** a equipe vê na hora **o que** está velho e **desde quando**, em vez de um "erro" genérico. É o "feedback gradual" que o plano previa desde o início, agora visível em todas as telas.
- **Decisão do candidato: `AGENTS.md` apontando para o `CLAUDE.md`.** O candidato pode usar modelos GPT no projeto, e eles leem `AGENTS.md`.
  - **O que a IA confirmou na documentação oficial do Claude Code:** com um `CLAUDE.md` presente, o Claude Code lê só ele e ignora o `AGENTS.md`.
  - **O que foi feito:** o `AGENTS.md` foi criado como **ponteiro**, mandando ler o `CLAUDE.md` inteiro e dizendo que todas as regras valem para qualquer agente. As regras continuam num lugar só.
  - **Alternativa registrada:** mover o conteúdo para o `AGENTS.md` e deixar no `CLAUDE.md` só a importação `@AGENTS.md`. Ela carrega as regras automaticamente nas duas ferramentas, sem depender de o agente seguir o ponteiro.

## 23. Política de agentes no Codex

- **Decisão do candidato:** aplicar no Codex a política de agentes do `CLAUDE.md`, com modelos GPT do escalão correspondente e esforço proporcional à tarefa.
- Para este projeto, **Sol** ocupa o escalão do **Opus**. **Astra** segue a mesma regra do **Fable** e só pode ser usado por ordem direta do candidato.
- O candidato completou as equivalências entre famílias e pediu para registrá-las no [`AGENTS.md`](../AGENTS.md#gpt-model-equivalents), que o Codex carrega na abertura da sessão.

## 24. Retomada da revisão do coletor no Codex

- **Pedido do candidato:** indicar no [README](../README.md#documentação) e no [CLAUDE.md](../CLAUDE.md#working-agreement-decisions-journal-and-plan) onde recuperar o contexto entre sessões.
- **Ponto de retomada informado pelo candidato:** revisão da entrega 6b e validação da etapa 7, com foco nos cenários de 429 e de sessão derrubada durante a carga. Os dois casos estão nos [testes de cenário](../apps/coletor/test/cenarios.test.ts). A revisão também retoma o tratamento do erro do driver do Postgres registrado na entrada 20.
- As decisões da 6b fora do plano seguem para avaliação na revisão e aprovação do candidato. A [sequência do plano](plano/etapas.md#sequência) situa a reconciliação na etapa 9.
- O candidato confirmou que a revisão no Claude havia sido iniciada e passou ao Codex a revisão independente com os três modelos equivalentes.

## 25. Revisão da 6b e decisões do candidato

- **Decisões do candidato.** Disponibilizar toda a lista antes dos históricos comuns e fazer a conferência com o painel na etapa 9. O candidato autorizou registrar os achados, consolidar as decisões no plano e aplicar as correções, com três rodadas completas consecutivas como critério de aceite.
- **Revisão independente.** Sol, Terra e Luna, com esforço alto, revisaram a 6b e os testes da etapa 7. Os 353 testes da versão revisada passaram em uma rodada, inclusive 429 e sessão derrubada. A causa dos travamentos anteriores ficou em aberto.
- **Achados reproduzidos.** Com latência de 450 ms e intervalo incremental de 250 ms, a fase A parou no offset 40 enquanto a lista continuava sendo consultada. Ao retirar a latência, avançou para 50. Outra reprodução mostrou que uma falha da versão 1 de um item marcou a versão 2, recém-pedida pela interface, como esgotada.
- **Achados de armazenamento e retomada.** Um detalhe atrasado ou malformado podia substituir estado ou histórico válidos. A conclusão da carga mudava a memória antes do banco, e um timestamp preservado de uma leitura anterior podia interromper o incremental. A migração inicial editada podia barrar volumes já existentes.
- **Achados de protocolo e testes.** A perda do lock durante trabalho em andamento exigia revisar a retomada pelo ponto de entrada real. Falhas 5xx persistentes podiam esgotar detalhes e um 404 estrutural avançava o último sucesso da rota. A comparação da etapa 7 não conferia as colunas tipadas e o encerramento podia deixar recursos abertos após uma falha.
- **Consolidação.** Os critérios da carga, o escalonamento e a conferência do painel estão no [plano de sincronização](plano/sincronizacao.md). O aceite das correções fica na [etapa 7](plano/etapas.md#sequência).
- **Validação.** Na primeira tentativa, 355 de 356 testes passaram. O teste de prioridade lia o histórico antes de o coletor emitir o log da mesma operação. A espera passou a exigir a gravação e o log, mantendo a verificação de precedência na fila. A contagem foi reiniciada.
- **Aceite da etapa 7.** Três execuções consecutivas de `make testar` passaram na versão corrigida. Cada uma passou por typecheck, validação das amostras e 356 testes, sem falhas, cancelamentos ou testes pulados. Os cenários de 429 e sessão derrubada passaram nas três. As suítes levaram 3 min 31 s, 3 min 33 s e 3 min 36 s. Postgres 17 descartável. A menor memória disponível observada foi de cerca de 4,1 GiB e a maior carga de 1 min foi de 10,31.

## 26. DDD estratégico em paralelo

- O candidato pediu para elaborar o item 11 em paralelo à validação da etapa 7 e verificar se a análise revelava ajustes na implementação. A síntese está em [Domínio e fronteiras](dominio.md).
- O candidato pediu para resolver os dois casos de status literal antes de avançar e preferiu subir a aplicação por conta própria. Os [comandos de execução](../README.md#desenvolvimento) distinguem o ensaio com o portal falso da sincronização com o portal real.

## 27. Uso da interface durante a sincronização

- Ao testar a aplicação, o candidato apontou que o `O` maiúsculo do código de rastreio se confundia com `0` na lista e levou a uma busca sem resultados. Pediu para conferir a leitura do código e a busca.
- O candidato propôs um atalho na lista para ver o estado da sincronização de cada entrega e perguntou se valeria incluir um painel próprio. Pediu para avaliar as ideias pelo [enunciado](../desafio.md).
- O candidato aprovou o botão na lista para consultar a data de atualização e saber se o histórico está em dia ou na fila. Para o painel, pediu uma análise do [bundle do portal](../bundle/) mantendo o tema escuro. Sugeriu indicadores no topo, um mapa de trânsito por UF ao lado da distribuição e do gráfico de 14 dias, e as entregas atualizadas recentemente abaixo. Pediu atenção à legibilidade e a tooltips acessíveis.
- O candidato sugeriu reaproveitar o tooltip em outros pontos e pediu avaliar quais componentes e padrões visuais do painel valem ser compartilhados, considerando a hierarquia própria dos KPIs.
- O candidato sugeriu incluir nos tooltips do mapa a última atualização por UF e um sinal acessível quando os dados estiverem desatualizados. Pediu avaliar se essa informação também faria sentido no gráfico.
- O candidato autorizou executar o painel assim que as definições estivessem claras. Pediu registrar suas propostas e indagações no diário e anotar no plano que o painel e a consulta de sincronização por entrega são um acréscimo de sua autoria à etapa de interface.
- Como referência para o painel, o candidato destacou a tipografia legível, a intensidade por UF e o tooltip que acompanha o ponto do gráfico. Perguntou se pontualidade e tempo médio podiam ser calculados com os dados já coletados. Deixou a divisão entre agentes a critério da IA e sugeriu passar um contexto específico para cada tarefa.
- Ao ver a prévia para desktop, o candidato pediu reduzir a coluna do mapa de cerca de metade da área para 30% a 35%, aproveitando melhor a largura para a distribuição e o gráfico.
- Na prévia seguinte, o candidato aprovou a largura do mapa e pediu que sua altura acompanhasse a coluna inteira da direita, somando a distribuição e o gráfico.
- Com a altura das colunas alinhada, o candidato pediu distribuir o conteúdo do mapa com título no topo, quadrados das UFs centralizados e legenda perto do rodapé.
- O candidato pediu tooltips mais discretos inspirados no portal, com a idade da última mudança legível sem separar o número da unidade. Pediu compartilhar a aparência do rastreio e dos status entre Entregas e Painel, remover o sublinhado constante, dar mais respiro aos selos e exibir a última atualização como tempo decorrido. Na tabela de recentes, pediu incluir a previsão depois do status, se já estivesse disponível nos dados.
- O candidato pediu que o clique em qualquer ponto da linha de recentes no Painel abra o detalhe da entrega, como na lista. Sugeriu consultar a sincronização rapidamente por hover nas duas tabelas.
- O candidato pediu simplificar o tooltip de sincronização com os rótulos Portal e Base, um ícone para cada origem e a idade de cada atualização no lugar da data e da hora.
- O candidato pediu reaproveitar os mesmos ícones nas demais telas que identificam o Portal e a Base. Preferiu um componente por ícone para que uma troca futura se propague a todos os usos.
- O candidato reforçou que o diário deve preservar suas perguntas, ideias e exigências para a equipe avaliadora acompanhar como ele entendeu o problema, desenvolveu a solução e refinou sua qualidade.
- O candidato pediu avisos no tooltip quando houver erro de servidor ou mudança técnica do portal, mesmo quando o item aparece em dia. Sugeriu manter um tooltip base para mudar o comportamento em um só lugar e compor variações para sincronização e gráfico.
- O candidato pediu ativar o tooltip de sincronização em toda a linha e deixar o ponteiro passar pelos balões sem bloquear os próximos alvos, como os estados do mapa. Para Entregas por etapa, propôs uma barra única segmentada com tooltips, totais maiores, um separador e um resumo com ocorrências em vermelho, deixando a aba de ocorrências para depois.
- Ao ver `retida_fiscalizacao` na prévia de Entregas por etapa, o candidato perguntou de onde vinha o código e pediu remover a linha de outros status e o segundo separador para simplificar o cartão.
- O candidato propôs aproximar o gráfico de 14 dias do portal com barras lado a lado para despachadas e entregues, legenda abaixo e tooltip maior, com data legível e a cor de cada série junto a seus valores.
- O candidato pediu dar mais destaque ao nome da etapa e à quantidade no tooltip da barra. Para os indicadores do topo, preferiu descrições curtas como no portal e propôs transferir as contagens de cálculo e a cobertura da amostra para tooltips no próprio cartão.
- O candidato pediu marcas arredondadas e folga no eixo vertical do gráfico. Usou como referência o pico de 443 despachos do exemplo que observou, com marcas de 150 em 150 até 600.
- O candidato esclareceu que a escala deve ser adaptativa. Para picos próximos de 443 e 500, o passo pode continuar em 150, estendendo o topo de 600 para 750 quando o pico ultrapassa 450.
- O candidato pediu que os tooltips da interface acompanhem o mouse, inclusive ao percorrer as linhas das tabelas. Pediu também retirar o botão separado de sincronização da lista de entregas, pois o tooltip já apresenta os dados na própria linha.
- O candidato pediu reorganizar os filtros de Entregas em um cartão com busca, status, UF de destino, data inicial de atualização, ordenação e botão Filtrar. Pediu que os filtros fossem estado da URL e que cliques no painel abrissem a lista já filtrada. Questionou o significado de ausentes e pediu mover o controle para uma área separada, com melhor apresentação.
- O candidato reforçou que o desenho dos filtros e a navegação pelo endereço da página também devem ficar registrados na jornada.
- Ao testar o controle de ausentes, o candidato aprovou a apresentação, mas ficou em dúvida sobre quais entregas entram nessa categoria. Pediu manter a explicação curta abaixo do controle e oferecer uma explicação mais completa em um tooltip.
- O candidato pediu refinar os menus dos filtros de Entregas, em especial UF de destino e ordenação, e acrescentar ícones às opções de status e de ordenação. Sugeriu um × vermelho junto de Filtrar para limpar os filtros quando houver algum ativo.
- O candidato aprovou a revisão dos menus e pediu o mesmo cuidado visual para o seletor de data e hora de Atualizadas desde. Pediu que um clique em qualquer parte da caixa abra o calendário, sem precisar localizar o ícone.
- O candidato pediu que Com ocorrência, no painel, mostre o cursor de clique e abra uma página de Ocorrências. Propôs reaproveitar os filtros e a tabela de Entregas, com os dados de ocorrências nessa página, e deixar o formulário de filtros responsável pelo estado na URL.
- O candidato pediu uma marca para a própria aplicação, tomando o logo do portal como referência, e um favicon para a aba do navegador. Sugeriu SVG como formato.
- O candidato pediu reorganizar as UFs em cerca de cinco colunas, com os quadrados distribuídos na vertical e espaços irregulares entre eles. Sugeriu estreitar o cartão sem comprimir os quadrados e aproveitar a altura para dar mais espaço aos gráficos ao lado.
- O candidato propôs abrir a aplicação no Painel e ordenar o menu como Painel, Entregas, Ocorrências e Sincronização. Pediu analisar a apresentação técnica de Sincronização antes de executar mudanças, com atenção à legibilidade dos alertas abertos, aos históricos, às cores e aos selos de estado. Sugeriu tooltips explicativos sobre os conceitos e estados dessa tela.
- O candidato aprovou a execução das mudanças de navegação e Sincronização. Ao rever a prévia do painel, pediu redistribuir as UFs em seis colunas, pois a composição de cinco dava a impressão de estar apertada. Também perguntou se o indicador amarelo de instabilidade era exclusivo do Painel e pediu que aparecesse em toda a aplicação.
- O candidato reforçou que suas perguntas, ideias e exigências devem ser registradas na jornada. Ao abrir uma entrega com ocorrência pelo Painel, observou que o bloco de busca de histórico permanecia na tela e pediu verificar se faltava implementação ou havia um erro. Citou três blocos amarelos, incluindo `historico_inicio` com 27 detecções. Pediu compactar os alertas, trocar códigos com underscores por rótulos legíveis, aproveitar ícones e tooltips e dar à linha do tempo fonte maior sem depender de negrito, mais espaço entre os eventos e destaque no hover. Depois de testar Sincronização, aprovou a apresentação e pediu que Alertas abertos fique no fim, para consultar primeiro o estado do coletor e a carga inicial.
- O candidato pediu mostrar há quanto tempo o evento ocorreu no tooltip do histórico, para evitar calcular a diferença a partir da data e da hora. Pediu manter a origem em uma linha, com o ícone da base um pouco maior. Autorizou registrar também as decisões da IA e publicar os commits no remoto.
- Na leitura da API local, o Codex observou sete entregas com ocorrência cujo histórico já estava guardado em ordem decrescente. O evento anunciado no resumo estava na primeira posição e o registro inicial, na última. A decisão foi inverter a sequência apenas quando a ordem e esses dois pontos correspondem, preservando a validação de divergências e resolvendo os alertas de início e sequência quando a releitura confirma a correção. O tooltip reaproveita o relógio da aplicação e encurta o rótulo da origem para caber em uma linha.

## 28. Trabalho da IA em paralelo ao Codex: portal falso, Docker isolado, DDD, modelo com dados reais, roteiro da demo e plano da etapa 9

Enquanto o Codex trabalhava no front-end, o candidato pediu à IA tarefas que não conflitassem com ele e que não derrubassem o servidor real, que estava sincronizando.

- **Retomada depois do limite de uso:** a IA encontrou o projeto real no ar (subido pelo candidato) e o trabalho do Codex sem commit. Por isso, não fez commit nem editou nenhum arquivo dele até o commit dele.
  - **Leitura do banco real:** 2.008 entregas, 16% de 5xx tratados sem queda, janela do limite variando de 3 a 13 s, 2 logins no dia e um atraso entre a mudança no portal e a gravação de ~41 s na mediana.
  - **Na prática,** isso foi a etapa 8, feita pelo candidato.
- **Portal falso mais fiel** (agente Sonnet, cópia isolada): 503 `servico_indisponivel` em JSON, janela de limite variável, 404 de rota inexistente igual ao real (`{"detail": "Not Found"}`) e falhas de mudança técnica.
- **Pergunta do candidato: o `make local` acumula lixo? Não existe um "make local down"?**
  - **A IA verificou:** o `make local` recria sempre os mesmos 4 containers; o "down" é o `make parar`.
  - **O risco real era outro:** a imagem `rotacerta-app` é compartilhada, e um build de teste trocaria o código do coletor real num reinício.
  - **Decisões do candidato:** liberar o Docker para agentes, desde que isolado; remover os bancos de teste antigos e as cópias de trabalho dos agentes.
  - **Conclusão:** `scripts/isolado.sh`, com projeto, imagem, portas e banco próprios, sem ler o `.env`. Testado com o real no ar: os containers reais não mudaram.
- **DDD revisado com a skill** (decisão da entrada 9):
  - **o que foi acrescentado:** subdomínios classificados, a fronteira de cada contexto justificada, agregados, mapa de contextos e casos de uso que cruzam fronteiras;
  - **decisão C1, resolvida pelo candidato:** a sincronização é core neste app. Quando ele disse "infraestrutura" (entrada 17), olhava pela perspectiva de entender o negócio do portal, em que ela é só um meio. As duas valem.
  - **Regra que vale nas duas perspectivas:** em relação ao negócio logístico, a sincronização copia e não julga.
- **Pergunta do candidato: há algo que adiante sem depender do Codex?** A IA propôs três frentes, e o candidato pediu os três revisores ao fim de cada uma.
  - **Modelo validado com os dados reais** (2.015 entregas, 10.254 ocorrências):
    - histórico completo, sem lacunas nem duplicatas;
    - o campo novo `canal_venda`, prova de que o portal evoluiu e a réplica aguentou;
    - dois tipos de ocorrência que não conhecíamos;
    - a máquina de estados real: cancelamento só antes da coleta, nada depois de um estado final, 92% de pontualidade.

    **Erro da IA:** ela escreveu 10.189 ocorrências, de uma leitura anterior, e os três revisores pegaram. **Divergência entre eles:** pôr os tipos novos no gerador do falso. A IA seguiu o Haiku: não pôr, para a hipótese do status deles não virar gabarito de teste.
  - **Roteiro da demo** (`docs/demo.md`). Os revisores conferiram as linhas de log no código e apontaram dois riscos: a etapa 9 pendente e o orçamento de logins. Entraram "o que acontece quando o portal falha" em cinco frases, a cola de comandos do plano B e a tabela "o que pedi / o que estava errado / como percebi".
  - **Plano da etapa 9** (`docs/plans/09-reconciliacao.md`). Os três revisores acharam as mesmas falhas:
    - "qualquer falha de página cancela" faria a varredura quase nunca terminar com 16% de 503;
    - a comparação com valor nulo deixaria uma entrega removida passar;
    - faltava uma trava contra ausência em massa;
    - qualquer 404 contaria como ausência.

    **Decisões do candidato:** seguir as recomendações (15 min, reler as não finais, finais como limitação, botão "reconciliar agora").
- **Achado do Codex que mudou o modelo:** 33 entregas chegaram com o histórico em ordem decrescente, o que viola a I3 depois de ela valer em 2.015 de 2.015. A IA registrou isso nas invariantes e no registro de incertezas.
  - **Ponto a conferir:** ficaram 33 alertas `historico_reescrito` abertos, provavelmente efeito da própria inversão.

## 29. A ordem do histórico passa a ser nossa

- **Pedido do candidato:** estudar se a correção do Codex para os históricos invertidos era boa ou se havia casos de borda.
- **Análise da IA:** a regra do Codex é conservadora e correta. Ela só inverte com quatro evidências: o registro está no fim, no horário da criação; o primeiro evento é a última ocorrência informada pelo portal; as datas são sempre decrescentes; há pelo menos dois eventos. Mas há seis casos de borda:
  1. a inversão não deixa rastro;
  2. 33 alertas `historico_reescrito` falsos, de antes da correção, ficariam abertos para sempre;
  3. um histórico invertido e com outro defeito é guardado de trás para frente;
  4. em eventos com o mesmo horário, a inversão troca a ordem entre eles;
  5. uma ocorrência retroativa acrescentada no fim é guardada fora de ordem e abre alerta;
  6. só o caso feliz tinha teste.
- **Decisão do candidato:** ordem não é erro do servidor. Basta mostrar que detectamos; **tudo o que depende de ordem, nós ordenamos internamente**. A aplicação fica saudável qualquer que seja o que chegue, apoiada no entendimento da estrutura e da tipagem que já fizemos.
- **Refinamentos da IA, aprovados e registrados no plano** (`docs/plano/sincronizacao.md`):
  - desempate estável pela ordem recebida, desfazendo antes uma sequência inteira decrescente;
  - "fora de ordem" deixa de ser alerta e vira log e contador (`historicos_reordenados`);
  - continuam como alerta o histórico que não começa no registro (faltam eventos) e a última ocorrência diferente da lista (histórico pendente);
  - **a I8 foi redefinida:** "histórico reescrito" só quando um evento guardado **some**. Inserção no meio não é reescrita. Isso também resolve os 33 falsos positivos.
- **Por quê:** a regra de reconhecimento só cobria um caso. O princípio "a ordem é nossa" cobre todos (invertido, misturado, retroativo) e fica mais simples de explicar na demo: "não confio na ordem que o portal manda; ordeno, e o log mostra quando veio fora de ordem".
- **Execução:** repassada ao agente da etapa 9, que trabalha nos mesmos arquivos, com testes para cada caso.

## 30. Etapa 9 implementada: decisões fora do plano, revisão e correções

- **Execução:** um agente Opus, em cópia isolada, implementou a etapa 9 e a ordem do histórico (entrada 29). Ele foi interrompido pelo limite de uso e retomado depois do reinício do limite.
  - **Teste ponta a ponta no Docker isolado** (1.862 entregas). Foram provocados uma remoção, uma mudança sem ocorrência, uma ocorrência no meio do histórico, 503 em 16% das requisições e um painel divergente. Todos foram detectados, e os alertas se resolveram ao desfazer.
  - **Integração:** no main, a suíte completa passou 461 de 461.
- **Decisões do agente fora do plano** (registradas com autorização do candidato):
  - **Histórico pendente por presença.** A regra do plano dizia: "última do histórico ordenado ≠ `ultima_ocorrencia` da lista → pendente". Ao pé da letra, uma ocorrência retroativa anunciada como última ficaria pendente para sempre, com o detalhe pedido a cada 5 s; dois cenários existentes falharam por isso. Agora o histórico fica pendente só se a `ultima_ocorrencia` da lista **não está** no histórico guardado. O Opus, na revisão, confirmou que é seguro: um evento novo silencioso continua sendo pego.
  - **Primeira varredura logo depois da carga inicial,** e não um intervalo depois dela.
  - **O painel não espera a releitura das não finais.** Essas releituras não mudam a contagem; o log diz "na fila para releitura".
  - **Varredura incompleta** (a autoverificação não fecha depois de 3 passadas): segue para o painel sem marcar nenhuma ausência e grava `completa: false`.
  - **Contagens do resumo só em memória:** zeram se o coletor reiniciar no meio da varredura.
  - **O teste da contagem usa a falha `painel_divergente`** em vez de alterar uma linha do banco, porque a própria varredura corrigiria a linha antes de ler o painel.
  - **Reconciliação desligada no preset rápido dos testes antigos,** que contam detalhes; os testes novos a ligam.
- **Revisão (Haiku × Sonnet × Opus):** nenhum problema importante, então não houve segunda rodada. Achados menores, todos corrigidos pelo mesmo agente:
  - painel fora por muito tempo prendia a varredura, que repetia a consulta a cada ciclo; agora conclui com "painel não lido" depois de uma tentativa;
  - o descarte da varredura e o "leitura completa" ficavam só em memória; foram para o banco (migração 0004);
  - um detalhe sempre pendente nunca esgotava e, se fosse da carga, bloqueava a reconciliação. **Escolha do agente:** espera dobrando (5 s, 10 s, 20 s…), esgotado na 6ª leitura (~2,5 min); volta se a entrega mudar ou a interface pedir;
  - o alerta de contagem ficava com a divergência antiga. **Escolha do agente:** resolver quando a divergência muda; reabre na 2ª varredura com a divergência nova, porque o alerta significa "a mesma divergência persistiu";
  - o contador `historicos_reordenados` disparava a cada releitura; agora só quando o histórico guardado muda;
  - cinco testes podiam passar sem provar o que diziam; foram reforçados, e entrou o caso que faltava (404 em HTML no detalhe de uma candidata).
- **Falso achado de um revisor:** o Haiku apontou que as candidatas a ausente reabrem itens esgotados. É intencional: só o detalhe confirma a ausência, e o custo é limitado a 5% da base, uma vez por varredura. Ficou um comentário no código.
- **Depois das correções:** a suíte completa teve 3 falhas por tempo esgotado.
  - Duas passam sozinhas: os prazos dos testes eram curtos para a máquina carregada.
  - Uma (empates instáveis de `criado_em`) se repetiu com outra semente e a máquina ociosa. Está em investigação pelo agente.

## 31. Etapa 9 no portal real e fechamento da etapa 8

- **Fim da investigação das falhas intermitentes** (agente Opus):
  - **Empates instáveis:** a expectativa do teste estava errada. A fase A desiste depois de 3 passadas complementares (medição: cerca de 3% das sementes com os grupos de empate do falso, muito maiores que os 2 pares do real), e quem completa é a reconciliação, que o teste deixava desligada. O cenário agora roda com ela ligada e exige que a entrega seja achada.
  - **Candidatas a ausente** esperavam atrás de ~40 releituras das não finais na mesma prioridade. Agora entram na frente.
  - **Corrida antiga** num teste do lock perdido, corrigida.
  - Duas rodadas seguidas da suíte completa: 467 de 467.
- **Pergunta do candidato:** "estamos na etapa 8 ou na 9? A 8 não está marcada."
  - **Resposta da IA:** na 9. A 8 aconteceu na prática quando o candidato rodou `make local` (entrada 28), mas a tabela não foi atualizada, falha da IA.
  - **O que faltava dela:** a observação e a releitura de ~10 entregas, que a etapa 9 faz de forma mais completa; e a duração da carga do zero, que fica para o ensaio.
- **Decisões do candidato:**
  - subir a etapa 9 no real para validar e **parar de novo depois** (ele não vai usar agora);
  - atualizar a tabela de etapas (8, 9 e 11);
  - seguir **até a etapa 13** e deixar a 14 (envio) para depois;
  - criar um lembrete periódico (a cada 20 min) para a IA retomar o trabalho pendente quando o limite de uso de 5 h renovar.
- **Validação no real** (06/12, 02:33 UTC):
  - `docker compose up --build` aplicou a migração 0004 (a 0003 já estava aplicada); a sessão salva foi reaproveitada, sem login;
  - os 33 alertas `historico_reescrito` da regra antiga foram resolvidos na partida, e os `historico_ordem` e `historico_inicio` da mesma origem também estão resolvidos;
  - **primeira varredura:** 1 min 5 s, 2.198 entregas, 0 divergências, 0 candidatas a ausente, 33 não finais relidas e **painel confere**. A I10 foi medida pela primeira vez;
  - **botão "reconciliar agora"** testado pela API (`POST /api/reconciliar`): a varredura 3 começou "pedida pela interface" e conferiu de novo (2 min 15 s, com 500 e 503 intermitentes no meio);
  - no fim: nenhum alerta aberto, nenhuma entrega ausente ou pendente, fila vazia. O projeto foi parado com `make parar`, que mantém a base e a sessão.
- **Documentação:** tabela de etapas (8, 9 e 11 concluídas); registro de incertezas com a janela do limite, o atraso de visibilidade, a mudança silenciosa, a retroativa e a latência medidos; I10 nos fatos verificados.

## 32. README final (etapa 12) e ensaio do zero (etapa 13)

- **README** escrito pela IA cobrindo o que o desafio pede: subir do zero, arquitetura com os porquês, como o portal foi descoberto (agora com a tabela das quatro perguntas do desafio), sessão, limites, falhas, deduplicação, atualização, o que guardamos além das entregas, hipóteses não confirmadas, uso da IA e o que ficou de fora.
- **Revisão (Haiku × Sonnet × Opus).** O Sonnet e o Haiku acharam só ajustes menores: nome do lock, ordem de prioridades, "18 requisições + 2 logins", a origem da hipótese do 429, a janela no roteiro. Dois achados do Haiku eram falsos: os exemplos de log citados vieram de linhas reais de 06/12. O Opus achou três importantes, e houve segunda rodada, aprovada:
  1. **Erro da IA que afetava uma decisão do candidato.** A limitação aceita na etapa 9 ("ocorrência inserida no meio do histórico de uma entrega final") se apoiava na premissa "abrir a entrega já busca o histórico atualizado", escrita pela IA no plano. Era falsa: a interface só buscava quando o histórico estava pendente, e uma inserção no meio não muda a lista nem o hash. **Decisão da IA:** abrir uma entrega passou a pedir uma releitura silenciosa do histórico (uma por abertura; a API agrupa pedidos em 10 s e respeita o backoff do portal). A premissa passou a valer, e o plano da etapa 9 ganhou uma nota de correção.
  2. O ajuste de versão no `.env` precisa de `docker compose up -d coletor`: um `restart` não relê o `.env`.
  3. A seção de descoberta mostrava o método, mas não as respostas, nem as ferramentas do navegador.
- **Ajuste de log** (nit do Opus): o pedido da interface agora loga "conferido, sem mudança" quando o histórico não mudou, para a demo não sugerir uma mudança a cada clique.
- **Ensaio do zero** (06/12, de madrugada):
  - **Isolamento:** o `docker-compose.yml` fixa o nome `rotacerta`, então um `make zerar` num clone apagaria o volume do banco real. A IA rodou o ensaio com `COMPOSE_PROJECT_NAME=rotacerta-ensaio`, depois de confirmar que essa variável tem precedência; o volume real ficou intacto.
  - **Números:**
    - subida em 21 s (build sem cache em 13 s, com as imagens base já baixadas);
    - 1 login;
    - lista de 2.201 entregas em 1 min;
    - **2.280 históricos em 83 min** (~0,5 por segundo);
    - primeira varredura em 2 min 7 s, com o painel conferindo;
    - 3.268 requisições, 505 delas com 500/503, todas absorvidas;
    - nenhum alerta.
  - O ensaio e o clone foram removidos ao fim.
- **Decisões pendentes, que o candidato vai resolver depois** (registradas também em `docs/plano/etapas.md`):
  - **Demo e tempo da carga:** os históricos levam ~83 min, e a parte 1 da demo tem ~20 min. Um "subir do zero" ao vivo mostra a lista inteira em 1 min e os históricos ainda chegando; abrir uma entrega busca o histórico dela na hora. Alternativa: subir antes da chamada e mostrar o do-zero só no começo.
  - **Ritmo dos históricos:** a 50% do limite anunciado (40 por ~13 s), o teto seria ~1,5 requisição por segundo; o medido foi ~0,5. Parte da diferença vem das retentativas de 500/503 e das pausas perto do fim da janela, mas a causa não foi investigada. A IA não mexeu no limitador: a meta é ser bom cliente, e a mudança é arriscada perto da demo.

## 33. O ritmo dos históricos é o teto do portal

- **Contexto:** o candidato passou o trabalho do VS Code para uma sessão remota e autorizou investigar o ritmo dos históricos (pendência da entrada 32), corrigir a documentação, registrar o achado e fazer depois uma revisão geral e uma passada na documentação atrás de ambiguidades e contradições.
- **Como a IA investigou:**
  - os carimbos da carga de 05/12 no banco mostraram um ritmo estável (~0,45 histórico por segundo, mediana de 1,45 s entre históricos), sem pausas longas;
  - com o coletor real ligado por ~3 min, o log mostrou o `Reset` **crescendo** com o uso (2 → 30 s em um minuto), e o ritmo caindo junto;
  - uma sonda somente leitura (~50 detalhes com o token já emitido, sem renovar a sessão e sem login, com o coletor parado) registrou `Limit`/`Remaining`/`Reset` em três ritmos.
- **Achado:** o `Reset` não é a contagem regressiva de uma janela fixa. Ele vale ~1,5 s por pedido usado e é o tempo até a cota de 40 encher de novo; a cota se recompõe a ~40 por minuto (~0,67/s). O ensaio confere: 3.268 requisições ÷ 0,67/s = 82 min, medidos 83.
- **Erro da IA:** a leitura "janela de 2 a 13 s", nas entradas 28 e 32, no README e no registro de incertezas, e a conta "a 50% do limite daria ~1,5/s", apresentada ao candidato como possível folga. O `Reset` só parecia uma janela porque o coletor usava pouco da cota. O modelo de carga da etapa 4 estimava a fase B em 6–10 min pela latência; a vazão real é a da cota.
- **Decisão da IA, aceita pelo candidato: o limitador fica como está.** A fórmula (metade da cota ÷ maior `Reset` recente) se estabiliza sozinha na recomposição da cota, com metade dela guardada, e cede quando outro cliente gasta a mesma cota. Mais rápido, só passando do limite. Mudaram só o comentário e o texto do log (`cota de 40 requisições, ~N s para recompor`; `restam N de 40 na cota`).
- **Documentação corrigida:** README, `portal.md` (com a sonda), registro de incertezas, modelo de carga, `sincronizacao.md`, roteiro da demo, READMEs do coletor e do falso, nota no plano da etapa 9.
- **Lacuna registrada, sem correção:** o portal falso imita o limite com uma janela fixa de duração variável e não reproduz a recomposição gradual. Basta para testar `Reset`, `Retry-After` e 429.
- **Consequência para a demo:** nenhuma carga completa de históricos cabe em menos de ~80 min sem passar do limite, o que reforça subir antes da chamada (decisão ainda do candidato).

## 34. Revisão geral e passada de documentação

- **Pedido do candidato:** depois da investigação do ritmo, uma revisão geral do projeto e uma passada só de documentação atrás de ambiguidades e contradições. Ao autorizar as correções, impôs uma condição: **nenhuma correção pode passar a depender de o portal, ou de uma rota dele, estar funcionando**, porque o portal estará instável na avaliação.
- **Revisão geral (Haiku × Sonnet × Opus, sem o contexto da conversa, só leitura).** Nenhum achado sobre dados já gravados; todos eram situações que o portal real ainda não produziu. A IA conferiu cada um no código antes de propor. Os que mudaram código:
  1. **Crítico (Haiku): um dado que o banco recusa travava a fila.** Um caractere nulo num texto do detalhe faz o Postgres recusar a gravação; o erro não era do portal, então o item voltava à frente da fila sem contar tentativa, e incremental, carga e reconciliação paravam. Agora é falha daquela entrega, com o alerta novo `gravacao_recusada`. Na lista, o item já era pulado, mas só com log: ganhou o mesmo alerta.
  2. **Importante (Sonnet): um 500 que se repete numa entrega só nunca esgotava.** Era tratado como "portal fora": adiado sem contar tentativa, para sempre, gastando ~4 requisições por volta e segurando a reconciliação. Agora conta como falha da entrega depois de 3 falhas seguidas **enquanto outros detalhes respondem**.
  3. **Importante (Opus): um item esgotado nunca voltava sozinho**, e uma entrega final podia ficar com o histórico incompleto até alguém abri-la. Não reabrir era decisão do plano da etapa 9 (senão toda varredura reabriria os mesmos). Agora a varredura devolve à fila até 20 esgotados há mais de 15 min, com **uma** tentativa: o custo por varredura fica limitado.
  4. **Importante (Opus): `Retry-After` era ignorado num 5xx.** O desafio diz "se o portal pedir para esperar, espere". Agora um 503 com `Retry-After` pausa tudo pelo tempo pedido (teto de 1 h). Na sonda de 06/12, os 500 do real não traziam o cabeçalho, então o comportamento atual contra o real não muda.
  5. Menores: o detalhe da API e a página Sincronização leem numa fotografia só (`repeatable read`); o `Retry-After` do login aceita data HTTP; a interface avisa quando a releitura automática ao abrir uma entrega falha; um 404 do detalhe fora de uma varredura antecipa a próxima (no máximo uma a cada 5 min).
- **Como a condição do candidato mudou uma correção.** Na primeira versão do item 2, a prova de que "o portal está de pé" era qualquer resposta do portal. A IA percebeu, ao revisar contra a condição, que com a rota de detalhe inteira fora e a lista respondendo, todos os itens contariam falha e esgotariam, e a recuperação ficaria lenta. A prova passou a ser só a rota de detalhe. Um teste cobre exatamente esse caso: detalhe fora, lista respondendo, nenhum item conta ou esgota, e tudo converge quando a rota volta.
- **Verificação contra a condição, item a item:** 1, 6 e o alerta só usam o banco; 2 só conta com outros detalhes respondendo, senão nada muda; 3 só usa o banco, e com o portal fora o item reaberto volta a ser adiado sem contar; 4 só faz o coletor esperar mais; a antecipação da varredura só grava um pedido no banco, e a varredura segue as regras de sempre para falhas.
- **Não corrigidos, documentados no README:** a varredura descartada aos 30 min aguentaria ~900 não finais (hoje ~33); a senha do Postgres local no `docker-compose.yml` (só `127.0.0.1`, não é credencial do portal). Um achado do Sonnet (login contado se o coletor for parado no instante do login) já estava coberto: a conferência de encerramento roda logo antes; sobra uma corrida de milissegundos.
- **Erro da IA durante as correções:** para desfazer um contador, a IA restaurou o arquivo `http.ts` inteiro com `git checkout` e apagou junto a correção do `Retry-After`. Percebeu na hora pela lista de arquivos alterados e refez a correção antes dos testes.
- **Testes:** o portal falso ganhou a opção `codigo` no `erro_500` (só o detalhe daquela entrega falha). Seis testes novos (`apps/coletor/test/revisao-geral.test.ts`): caractere nulo na lista e no detalhe, 500 numa entrega só, detalhe inteiro fora com a lista respondendo, reabertura de esgotados e `Retry-After` num 503.
- **Passada de documentação (Sonnet, só leitura):** 17 achados, todos corrigidos. Os mais importantes: `sincronizacao.md` mandava "reiniciar" depois de mudar o `.env` (o certo é recriar o coletor); "repouso" tinha dois sentidos (o modo `MODO_COLETOR=repouso` e "sem a interface aberta"); restos da leitura antiga do limite; pendências já feitas em `dominio.md`; o README do coletor sem sumário. O fato de que o front-end do portal recarrega a lista a cada 30 s ganhou procedência (inferido do bundle) em `portal.md`.
- **Segunda rodada (Opus, sobre o commit das correções).** Veredito: nenhuma correção piora o comportamento com o portal inteiro fora ou com a rota de detalhe fora; a 1 aprovada, as demais com ressalvas. O que mudou por causa dela:
  - **Timeout e rede deixaram de contar como falha da entrega**; só o 5xx conta. Com o portal lento, só os históricos grandes poderiam passar de 15 s, e eles esgotariam por culpa do portal, recuperando-se devagar. É a condição do candidato, que a primeira versão ainda não cumpria por completo.
  - **Uma afirmação da IA estava exagerada:** a entrada acima dizia que o 500 de uma entrega só "nunca esgotava" e agora esgota. Isso só vale quando há outros detalhes na fila. Sozinha, ela continua como antes, adiada a ~4 requisições por minuto. A IA decidiu não mudar: sem outros detalhes para comparar, não há como separar "entrega quebrada" de "portal fora", e uma espera crescente por item atrasaria a recuperação quando o portal voltasse. Ficou documentado.
  - "Esgotados há mais de 15 min" era impreciso: conta da última espera do item, então são 15 a 25 min depois de esgotar. O texto foi corrigido.
  - A reabertura confere de novo `estado = 'esgotada'`, para não rebaixar um pedido da interface que chegue no mesmo instante.
  - Cada entrega antecipa a varredura no máximo uma vez por hora (uma entrega com 404 permanente faria varreduras a cada 5 min).
  - O aviso da interface some quando um pedido dá certo.
  - O registro de incertezas passou a dizer que não se verificou se os `503 servico_indisponivel` do real trazem `Retry-After`.
  - Testes reforçados: a pausa do `Retry-After` vale para uma segunda requisição simultânea; a antecipação tem teste, inclusive "uma vez por hora"; "esgotado recente não volta"; o alerta resolve quando o portal corrige o dado; o teste da reabertura deixou de depender de qual varredura a pega. Dois comentários fora do lugar foram corrigidos.

## 35. Conformidade com o enunciado, meta-revisão e "pelo em ovo"

- **Pedido do candidato:** uma nova revisão com os três modelos, só para garantir que o entregue cumpre o enunciado, "de forma imprescindível".
- **O que a IA fez:**
  - três auditores (Haiku × Sonnet × Opus, só leitura) montaram uma matriz requisito por requisito a partir das 183 linhas de `desafio.md`;
  - como a leitura não confirma o que só a execução mostra, a IA subiu o projeto do zero contra o **portal falso** (projeto e base separados, sem tocar no real): 24 s até tudo saudável, 1.862 entregas e 1.922 históricos;
  - escreveu um **conferidor independente**, que lê o portal como um cliente qualquer e compara com a API da interface: lista inteira, os 8 status, paginação, busca e 253 históricos. **Zero divergências**;
  - provocou falhas como os avaliadores fariam: 500 em 30%, 503, latência, JSON truncado, 429, manutenção e sessão derrubada duas vezes (com o login dando 500). Também mexeu nos dados: 13 mudanças de status, 3 entregas novas, uma removida, uma mudança silenciosa, uma retroativa e uma inserida no meio. O coletor não caiu, não gastou o orçamento de logins e voltou sozinho. Depois da reconciliação, o conferidor deu **zero divergências** de novo.
  - Um comando foi bloqueado por uma checagem de segurança, que leu o `DELETE` HTTP do controle do falso como remoção de arquivos. A IA não contornou a checagem: usou a rota `POST …/desligar`, que o falso já tinha.
- **A análise da IA e a meta-revisão.** Os auditores confirmaram todos os requisitos obrigatórios. Com os achados deles, a IA apresentou cinco propostas (A a E), tratando como bloqueante a **A**: a reconciliação só roda depois da carga dos históricos, ~83 min contra o real. **Ideia do candidato:** antes de aprovar, mandar os três modelos avaliarem a própria análise (coerência, risco de bugs e se fugia do objetivo). Os três concordaram que os fatos estavam certos e o peso, errado:
  - **Erro da IA:** a proposta "subir antes da chamada" contrariava o enunciado (seção 6: a demo sobe **do zero, com a base vazia**);
  - **Erro da IA:** a correção da A no escalonador criaria bugs. Com a rota da lista fora, a carga dos históricos pararia, o que fere a regra do candidato. As confirmações de ausência atrasariam as mudanças de status em até ~3 min. E o painel abriria um alerta falso de contagem durante a carga;
  - a A já estava documentada no README e no roteiro da demo, e a IA não tinha visto;
  - exageros: B ("sem alerta": há log e contagem de esgotados), C (o próprio portal não mostra o tipo da ocorrência) e D (um prazo que cresce prenderia a fila serial);
  - **Falso achado de um revisor:** o Sonnet disse que o README errava ao incluir a releitura das não finais no prazo de 30 min. A IA conferiu: o certo é o que o Opus disse, a releitura conta **quando há candidatas a ausente**. O texto ganhou essa precisão.
- **Pergunta do candidato: "isso não é pelo em ovo?"** Ele lembrou que o painel, a página de ocorrências e a de sincronização eram bônus, e perguntou se aqueles detalhes travariam o ao vivo. A IA refez a análise sozinha contra o enunciado: a interface exige **no mínimo** lista com filtro e paginação, e detalhe com histórico. Nenhum dos cinco itens trava a demo. O que pesa é subir do zero, mostrar a carga, continuar sincronizado e explicar com as próprias palavras.
- **Decisão do candidato: não mexer mais no código.** As prioridades passam a ser:
  1. o envio do repositório (o único requisito ainda não cumprido);
  2. um ensaio curto do zero contra o real com o código final;
  3. ensaiar a fala com o `docs/demo.md`.
- **Pergunta do candidato: o diário mostra como ele raciocina e aprende?** A IA respondeu que mostra as decisões, mas pouco do porquê na voz dele: as entradas 27 e 28 viraram lista de pedidos, e o aprendizado não estava marcado. **Decisão do candidato:** criar uma síntese de uma página, [`raciocinio.md`](raciocinio.md), com os padrões e os links para este diário, escrita pela IA como rascunho para ele revisar com as próprias palavras.

## 36. A ideia do worker, registrada depois

- **O que aconteceu:** ao pedir à IA uma descrição da arquitetura, o candidato lembrou que a primeira ideia dele para o problema tinha sido um **worker lendo o portal continuamente**, e perguntou se isso estava no diário. Não estava: a IA procurou por "worker", "segundo plano" e "ficar lendo" e não achou nada. A ideia tinha ficado só na conversa.
- **Pedido do candidato:** registrar a ideia **no ponto em que ela aconteceu**, na [entrada 5](#5-coletar-o-máximo-localmente-num-único-lote) (logo depois do CSS e do bundle, quando a análise das rotas HTTP começou), para o diário seguir a ordem real dos fatos. E deixar claro, ali e aqui, que **a lembrança e o registro vieram depois**, no fim do trabalho.
- **Por que o candidato pediu assim, nas palavras dele:** por transparência. Ele poderia ter inserido a ideia na entrada 5 como se tivesse sido anotada na hora, e preferiu deixar visível que lembrou depois e pediu o registro.
- **A única edição numa entrada antiga do diário**, que é append-only: o acréscimo na entrada 5 vem marcado com a data e o link para esta entrada.

## 37. Ensaio curto do zero com o código final

- **Pedido do candidato:** rodar um ensaio curto do zero contra o portal real, com o código final, e apagar a pasta do ensaio no fim.
- **Como a IA fez:**
  - clone limpo, no commit final, numa pasta temporária. O clone pelo GitHub travou, porque o repositório é privado e o git ficou pedindo credenciais; a IA clonou do repositório local, idêntico ao remoto;
  - comandos do README, mas num projeto Docker separado (`-p rotacerta-ensaio`, outras portas), com build sem cache. O volume real (`rotacerta_dados-pg`) não foi tocado;
  - ~4 min de coletor. Depois foram apagados os containers, o volume do ensaio e o clone, que tinha uma cópia do `.env`.
- **Resultado:**
  - subida em 23 s (build sem cache em 15 s);
  - 1 login;
  - lista de **2.613 entregas** em 1 min 13 s, autoverificação ok;
  - históricos a ~0,4 por segundo e subindo;
  - 500, 503 e lentidão do real absorvidos;
  - o incremental pegou uma entrega criada depois da carga;
  - nenhum alerta.
  - O item do checklist "sobe do zero com os comandos do README, testado em uma base vazia" fica cumprido com o código final.
- **Achados (registrados em `docs/plano/portal.md`, no registro de incertezas e no modelo de carga):**
  - **o portal encurtou o token de ~3–4 min para 2 min.** O coletor renovou sozinho, sem login extra, porque lê a validade de cada resposta: mais uma prova de que o portal evolui;
  - **a conta cresceu de 2.201 para 2.613 entregas**, e a carga completa dos históricos passa de ~83 para ~110 min estimados. A lista continua aparecendo em ~1 min.
- **Erro da IA, percebido na hora:** a primeira leitura da página Sincronização indicou "2 alertas abertos". Era o script contando as chaves do bloco de alertas. A consulta direta ao banco mostrou zero.
- **Decisão pendente que o enunciado resolve:** "subir antes da chamada ou do zero ao vivo" saiu da lista do plano. A seção 6 manda subir do zero ([entrada 35](#35-conformidade-com-o-enunciado-meta-revisão-e-pelo-em-ovo)).

## 38. Segurança: injeção pelo portal, senhas e LGPD

- **As preocupações do candidato, que puxaram esta entrada.** Nenhuma delas veio da IA nem de um revisor; todas são perguntas dele:
  - **o portal como porta de ataque, e não só como fonte de falhas.** Até aqui, "o portal muda" era tratado como instabilidade ou evolução (campo novo, versão nova). O candidato percebeu que, se os avaliadores controlam as respostas do portal, os dados que chegam por ali são entrada não confiável, e perguntou se um texto malicioso poderia virar comando no nosso banco;
  - **cautela antes de corrigir.** Mesmo com uma correção pequena, ele pediu primeiro a análise de quão delicada ela era e se podia introduzir bugs, e só então autorizou. É a mesma linha da meta-revisão da [entrada 35](#35-conformidade-com-o-enunciado-meta-revisão-e-pelo-em-ovo): a dois dias do fim, uma correção errada custa mais que o problema;
  - **as credenciais:** se havia alguma senha ou chave colada no código, se o `.env` estava mesmo fora do git e se a senha do portal era criptografada de alguma forma;
  - **a privacidade dos dados:** se a aplicação respeita a LGPD (e o GDPR), mesmo sem o desafio pedir. É pensar na aplicação como um produto que guarda dados de pessoas, e não só como um exercício.
- **Pergunta do candidato, depois de enviar o repositório no portal:** os avaliadores podem alterar as respostas do portal. Daria para fazer SQL injection por ali? A aplicação está defendida?
- **Análise da IA no código:**
  - todo valor vai ao banco como parâmetro (postgres.js com template marcado);
  - os nomes de coluna vêm de uma lista fixa do contrato, nunca de chaves do portal;
  - os poucos SQL montados como texto usam só constantes nossas (a ordenação vem de uma tabela fixa, a lista de colunas é fixa, as migrações vêm do repositório);
  - os parâmetros da API passam pelo Zod, e a busca escapa o `LIKE`;
  - a interface não usa HTML cru em lugar nenhum;
  - o código de rastreio entra na URL do detalhe codificado.
- **Prova no portal falso "malicioso":**
  - um status `entregue'; DROP TABLE entregas; --`, um tipo `x' OR '1'='1` e uma descrição com `<script>` foram gravados literalmente, e as 9 tabelas e as 1.862 entregas continuaram intactas;
  - uma busca com SQL pela API devolveu 0 resultados, e uma ordenação com SQL foi recusada com 400;
  - o XSS foi conferido só no código: não havia navegador headless na máquina.
- **Achado da IA: linha forjada no log.** Um status com quebra de linha fez aparecer no terminal `[sessao] login nº 99 (linha FORJADA)` como se fosse real. Não afetava os dados, mas os logs são o que a demo mostra.
- **Pedido do candidato:** checar se a correção podia introduzir bugs e se era delicada, e só então corrigir. A IA conferiu que nenhuma mensagem legítima tinha quebra de linha, que o escape vem depois da redação dos segredos e que a API usa outro log. **Correção:** os caracteres de controle saem visíveis (`\n`, `\r`, `\u001b`), e o tab fica. Três testes novos; suíte completa 477 de 477.
- **Pergunta do candidato: senhas e chaves estão seguras? A senha é criptografada? E a LGPD/GDPR?**
  - O `.env` está fora do git e da imagem e nunca entrou no histórico. Não há token no histórico, e as únicas senhas no código são a do Postgres local e a do portal falso. A IA não varreu o histórico pela senha real, porque isso exigiria ler o `.env` (o `AGENTS.md` proíbe), e deixou ao candidato um comando que só imprime a contagem. Recomendou `chmod 600 .env`, porque a permissão estava `664`.
  - A aplicação não tem login próprio. A senha é a do portal e não pode virar hash, porque o coletor precisa enviá-la: ela sai só por HTTPS, nunca vai para o banco e é redigida nos logs. Os tokens de sessão ficam em texto puro no Postgres local, por escolha.
  - LGPD (o GDPR é o equivalente europeu): o dado pessoal é o nome do destinatário pessoa física. O que está alinhado: necessidade, tudo local, logs sem nomes. O que um produto exigiria: retenção, criptografia em repouso, controle de acesso e filtro no JSON bruto.
- **Decisão do candidato:** registrar esta análise e acrescentar ao README a seção "Segurança e dados pessoais (LGPD)".

## 39. O gráfico de 14 dias não batia com o portal (achado do candidato)

- **O que o candidato viu:** depois de um `make do-zero`, com a carga mostrando 100%, comparou o gráfico "Despachadas e entregues nos últimos 14 dias" do nosso painel com o do portal. No dia 04/12, o portal mostrava **443 despachadas e 409 entregues**, e o nosso, **0 despachadas** e 409 entregues. Ele classificou como grave e lembrou que, no teste da véspera, não tinha notado nada.
- **Causa, encontrada pela IA no bundle do portal:** o gráfico do portal desenha o campo `criadas` do painel com o rótulo "Despachadas" (`dataKey:"criadas", name:"Despachadas"`), ou seja, a **data de registro** da entrega. O nosso painel desenhava outra métrica: a primeira ocorrência `saida_filial` de cada entrega, que só existe no **histórico**. A API já calculava `criadas` (443 em 04/12, igual ao portal), mas a interface não a usava. A escolha da métrica vem da implementação da interface ([entrada 27](#27-uso-da-interface-durante-a-sincronização)), sem comparação com o bundle.
- **Por que só apareceu agora:** os "100%" eram da **lista**, que termina em ~1 min. Dos 2.618 históricos, só 71 tinham chegado, porque a carga deles leva ~110 min contra o real. Sem histórico não há `saida_filial`, então a série ficou zerada. Na véspera, a base tinha todos os históricos e os números pareciam plausíveis, mas, mesmo completos, nunca seriam os do portal.
- **Correção (só na interface):** a série "Despachadas" passa a desenhar `criadas`, como o portal. Ela vem da lista, então bate desde o primeiro minuto da carga. O coletor e a API não mudam (a API continua expondo `despachadas`, agora documentada como "não é a série do portal"), e nada passa a depender do portal. Typecheck, os 62 testes da interface e o build passam.
- **Lição:** "dados iguais aos do portal" (enunciado, seção 1) vale também para os rótulos. Um nome igual ("Despachadas") com outra definição engana mais que um nome diferente. A conferência que pegou isso foi a do candidato, olhando as duas telas lado a lado.

## 40. Tempo médio do painel: a mesma métrica, mostrada como o portal

- **O que o candidato viu:** durante uma carga do zero, o nosso tempo médio de entrega mostrava **1,5 h** e o do portal, **0,9 dia** (~21,6 h). Ele perguntou de onde vinha a diferença.
- **Causa, conferida pela IA na base:** a definição é a mesma nos dois ("da coleta à entrega, últimos 30 dias"; a coleta é a ocorrência `coleta_realizada`), mas a coleta só existe no **histórico**. Os históricos chegam um por vez, das entregas mais recentes para as mais antigas. Naquele momento, só 95 dos 1.763 entregues tinham histórico, todos de entregas criadas no mesmo dia, de ciclo curto (1,4 h). A média saía de uma amostra pequena e enviesada.
- **Perguntas do candidato que esclareceram a conversa:**
  - "Que carga é essa, se a carga já está em 2.618 de 2.618?" A IA tinha usado "carga" para duas coisas. A **lista** termina em ~1,5 min (~53 requisições de 50 entregas). Os **históricos** pedem uma requisição por entrega e, com a cota de ~40 por minuto do portal, levam ~110 min.
  - "Então a demo vai esperar 110 minutos?" Não. Com a lista, o painel (conferido igual ao portal), a busca, os filtros e as mudanças em ~10 s já funcionam, e abrir uma entrega busca o histórico dela na hora. Os históricos chegando no log **são** a "carga inicial" que o enunciado pede para mostrar.
  - "Não dá para consumir o histórico direto?" A IA conferiu no bundle: o front-end do portal só usa três rotas de dados (a lista, com só a última ocorrência; o detalhe; o painel), e nenhum parâmetro traz o histórico em lote. Testar parâmetros que o front-end não usa seria sondar o portal, o que o projeto evita desde o início.
- **Pedido do candidato: o ajuste do tempo médio.** Só na interface, numa regra pura e testada: o valor sai em **dias**, como o portal ("0,9 dias"), e, enquanto menos de 90% das entregues têm o histórico com a coleta, aparece "— aguardando históricos (X%)" no lugar de uma média enganosa. O critério se sustenta porque toda entrega entregue passa pela coleta (1.913 de 1.913 observadas). Quatro testes novos; 66 testes da interface, typecheck e build passam.
- **Conferência do painel inteiro, a pedido do candidato:** com a lista completa, batem com o portal os status, o gráfico de 14 dias (depois da [entrada 39](#39-o-gráfico-de-14-dias-não-batia-com-o-portal-achado-do-candidato)), em trânsito, atrasadas, o mapa por UF, a pontualidade (96,2%) e as entregues hoje. **Erro da IA:** a primeira comparação foi feita no meio de uma carga do zero, que o candidato tinha acabado de reiniciar, e acusou uma divergência enorme que não existia. Depois que a lista fechou, bateu tudo.
- **O candidato não gostou do "aguardando históricos" e pediu o número de volta.** Para ele, o hover já mostrava a cobertura ("428 de 1.765"); bastava destacar o valor enquanto a carga não termina. **Decisão do candidato:** o número volta, sempre em dias como o portal, e fica **amarelo**, com o resumo "Parcial: históricos ainda chegando", enquanto menos de 90% das entregues têm o histórico com a coleta; o hover explica quanto já chegou e por que a média ainda vai mudar. A IA editou os componentes direto, em vez de reverter o commit, para não desfazer o registro desta entrada.

## 41. Envio do repositório e repositório público

- **Decisão do candidato:** tornou o repositório **público** e enviou o link no portal ("Enviar repositório"). Antes disso, já tinha enviado uma vez e reenviado o mesmo link depois de uma mudança.
- **Pergunta do candidato: se o link não muda, por que reenviar?** O enunciado (seção 5) só diz que dá para enviar mais de uma vez e que "vale o último envio"; não diz se a equipe olha o repositório no prazo ou como estava no envio. Recomendação da IA: reenviar o mesmo link uma vez depois da última mudança, antes do prazo (terça, 11:00). Não custa nada e elimina a dúvida.
- **Ponto em aberto, levantado pela IA:** com o repositório público, ficam visíveis duas coisas que o plano marcava para "reavaliar antes de tornar público" (`docs/plano/etapas.md`, Decisões do candidato): o `bundle/`, cópia do front-end do portal (a ressalva dos três revisores era a relação com o parceiro), e o login `bruno.nunes` nas amostras. Não são segredos (os tokens estão redigidos). Fica com o candidato decidir se mantém público, volta a privado com acesso para a equipe ou tira os arquivos.

## 42. O README precisa ter todos os comandos de subida

- **Ressalva do candidato:** a FAQ do enunciado diz que a única exigência é "conseguir subir do zero com as instruções do README". O `make do-zero` existia no Makefile, mas no README aparecia só no fim de um parágrafo, e alguns alvos (`make ajuda`, `make falso-parar`) nem apareciam.
- **Decisão do candidato:** o `make do-zero` vai para o bloco de comandos de "Subir do zero", e o README ganha a tabela com todos os alvos do Makefile, cada um com o que faz.
