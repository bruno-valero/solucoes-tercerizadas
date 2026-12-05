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
