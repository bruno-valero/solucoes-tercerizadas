# Lote de validação (etapa 2)

Executado em **04/12/2026, ~21:15–21:30 (Brasília)** pelos scripts [`scripts/lote-validacao.py`](../../scripts/lote-validacao.py) e [`scripts/sonda-500.py`](../../scripts/sonda-500.py). Cada arquivo `.json` desta pasta é uma resposta real, com status, cabeçalhos relevantes e corpo; tokens estão redigidos. [`conclusoes.json`](conclusoes.json) é o resumo gerado pelo script.

## Objetivo

Responder, com o mínimo de tráfego, às dúvidas que travavam o desenho do coletor:
- a ordenação e o filtro de mudanças;
- o tamanho de página;
- a sessão;
- a identificação do cliente.

As revisões do plano tinham listado essas perguntas.

**Regras seguidas:**
- somente leitura;
- 3 s entre requisições;
- parar em qualquer 429 ou 5xx;
- nunca registrar token, cookie ou senha;
- não saturar o limite nem testar rotas que o front-end não usa.

## Resultados

| Pergunta | Resposta | Evidência | Impacto no coletor |
|---|---|---|---|
| O portal aceita `X-RC-Client` com valor próprio (`rotacerta-sync/0.1`)? | **Não.** `400 cliente_nao_suportado`, inclusive em `/auth/renovar` e `/auth/sessao` | `00a-*`, `00b-*` | Enviar `X-RC-Client: portal-web/3.4.1` é obrigatório. A identificação honesta fica no `User-Agent`, que o portal não verifica |
| `/auth/renovar` troca o cookie `rc_rt`? | **Sim, e o anterior é invalidado** (`401 sessao_invalida` ao reusá-lo) | `00c-*`, `sonda-1-*` | Guardar o cookie novo a cada renovação é obrigatório; a sessão precisa ser persistida |
| Os erros 5xx existem? | **Sim, intermitentes:** dois `500 erro_interno` seguidos na lista; a mesma consulta funcionou 90 s depois | `00d-*`, `00e-*`, `sonda-3-*`, `sonda-4-*` | Retentar 5xx com espera; registrar a saúde da rota |
| `ordenar=-atualizado_em` e `-criado_em` são decrescentes? Há empates? | **Decrescentes**, sem empates em 10 itens de cada | `02-*` a `05-*` | O princípio de paginação (offset em ordem decrescente) vale |
| `atualizado_desde` é inclusivo? Quais formatos aceita? | **Inclusivo.** Aceita ISO com fuso, sem fuso (interpretado como −03:00), UTC (`Z`) e só minutos (`2026-12-04T21:14`, como a tela envia). Os quatro deram o mesmo resultado, em ordem crescente | `06-*` a `09-*` | Filtro confiável para limitar o incremental (`marca − margem`) |
| `por_pagina=100` é aceito? | **Recortado em silêncio para 50** (sem erro) | `10-*` | Usar o `por_pagina` que a **resposta** devolve, nunca o pedido. A lista completa custa 36 páginas (1.756 entregas) |
| Um segundo login derruba a primeira sessão? | **Não.** Token e renovação da sessão 1 continuaram válidos | `12-*` a `14-*` | Navegador aberto na demo não expulsa o coletor |
| Qual é o limite de requisições? | **Mudou:** agora `X-RateLimit-Limit: 40`, reset de 2 s (antes 20, reset de 3–5 s). Em 06/12 se viu que o reset é o tempo até a cota encher, não uma janela ([`portal.md`](../../docs/plano/portal.md#limite-de-requisições)) | cabeçalhos de todas as respostas `/v2` | O portal evolui de verdade. O limite é sempre lido dos cabeçalhos, nunca fixado no código |
| Ritmo de crescimento | **+27 entregas em ~2 h** (1.729 às 19:26 → 1.756 às 21:20) | `11-*` | O salto 20 → 138 → 402 por dia era o histórico gerado na criação da conta, não aceleração. Estimativa para a demo: **~2,5–3 mil** entregas, não 5–8 mil |

## O que deu errado no caminho

1. **Primeira execução:** o script usou o `X-RC-Client` próprio e recebeu 400 já na renovação. Isso virou o primeiro achado. As respostas foram preservadas como evidência (`00a`, `00b`).
2. **Segunda execução:** a renovação funcionou e rotacionou o cookie, mas a lista devolveu **500 duas vezes**, e o script **não parou** porque só parava em 429 e 503. Foi uma falha do script, escrito pela IA.
   - **Correção:** parar em qualquer 5xx, com uma única nova tentativa após 15 s.
   - **Efeito colateral:** como o script não guardava o cookie rotacionado, a sessão antiga se perdeu, e foi preciso **1 login a mais**.
3. **Diagnóstico com uma sonda mínima** (`sonda-500.py`), depois de **90 s de pausa**. Foram 4 requisições: confirmaram que a rotação invalida o cookie anterior e que o 500 era intermitente, porque tanto a consulta padrão da tela quanto a do painel funcionaram.
4. **Terceira execução:** 14 requisições, todas bem-sucedidas.

**Custo total do lote:** 18 requisições à API e 2 logins (fora o login recusado pelo cabeçalho), nenhum 429.

## Sonda de versões da API (05/12, ~10:19)

Decisão do candidato (jornada, entrada 21): verificar se existem versões paralelas da rota de entregas, para estar preparado caso a versão mude durante a demo. Script [`scripts/sonda-versoes.py`](../../scripts/sonda-versoes.py): 1 login, `GET /v1/entregas?por_pagina=1` e `GET /v3/entregas?por_pagina=1`, com 5 s entre elas.

| Pergunta | Resposta | Evidência | Impacto no coletor |
|---|---|---|---|
| Existem `/v1` ou `/v3` da rota de entregas? | **Não:** as duas dão 404 | `versoes-2-*`, `versoes-3-*` | Só a `/v2` existe hoje; nada a adotar |
| Como o portal responde a uma rota inexistente? | `{"detail": "Not Found"}` (404 padrão do framework), **sem** cabeçalhos `X-RateLimit-*` e sem o envelope de erro da aplicação (`{"erro", "mensagem"}`, usado por exemplo no `nao_encontrado` do detalhe) | idem | Assinatura que distingue "a rota deixou de existir" (mudança técnica) de "entrega inexistente" e de "portal fora do ar" |
| Há cabeçalhos de versão ou de descontinuação (`Deprecation`, `Sunset`)? | Não, em nenhuma das respostas | idem | Nada a observar hoje; o coletor passa a registrá-los se aparecerem |

**O que deu errado:** a primeira execução enviou um login com credenciais **vazias** (`401 credenciais_invalidas`, `versoes-1-login.json`): o `.env` local não tinha `RC_LOGIN`/`RC_SENHA` e o script, escrito pela IA, não conferia isso. Custou uma tentativa de login. O script passou a recusar credenciais vazias antes de qualquer requisição. A segunda execução usou as credenciais corretas e sobrescreveu `versoes-1-login.json` com o login bem-sucedido.

