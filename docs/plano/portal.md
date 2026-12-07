# O que se sabe do portal

Fatos **validados** ou **observados** em respostas reais. As evidências estão em [`amostras-api/`](../../amostras-api/README.md); o relatório do lote de validação, com o que deu errado no caminho, em [`amostras-api/validacao/README.md`](../../amostras-api/validacao/README.md). O que ainda não se sabe está no [registro de incertezas](../modelo/incertezas.md).

- **API:** JSON em `/api/_/...`. **O cabeçalho `X-RC-Client: portal-web/3.4.1` é obrigatório:** com outro valor, até o login responde `400 cliente_nao_suportado` (validado).
- **Sessão:**
  - `POST /auth/sessao` devolve um JWT (~3–4 min em 04/12; **2 min em 07/12**, observado no ensaio curto: o portal mudou a validade, e o coletor a lê de cada resposta) e o cookie HttpOnly `rc_rt` (8 h, `Path=/api/_/auth`).
  - `POST /auth/renovar` usa o cookie e **funciona com o token já expirado** (observado). **A cada renovação o cookie é trocado e o anterior é invalidado** (`401 sessao_invalida`; validado).
  - Token vencido em rota autenticada devolve 401 `token_expirado`.
  - **O login tem limite próprio** (`limite_excedido`; inferido do bundle).
  - **Um segundo login não derruba a sessão anterior** (validado): o navegador aberto na demo não expulsa o coletor.
- **Dados:**
  - `GET /v2/entregas`, paginado por offset (`pagina`, `por_pagina`).
  - **`por_pagina` é recortado em silêncio para 50** (validado): valem os valores devolvidos na resposta, não os pedidos.
  - Filtros: `status`, `uf_destino`, `busca`, `atualizado_desde`.
  - **`atualizado_desde` é inclusivo** e aceita ISO com fuso, sem fuso (lido como −03:00), UTC (`Z`) e só até os minutos (validado).
  - `ordenar` aceita `-criado_em`, `-atualizado_em` e `atualizado_em`. As **duas ordens decrescentes foram confirmadas** (validado).
  - A lista traz todos os campos escalares e a `ultima_ocorrencia`. O histórico completo só vem no detalhe (`GET /v2/entregas/{codigo}`; código inexistente → 404 `nao_encontrado`).
- **Conta** (inferido do bundle; a amostra real só mostrou a conta liberada):
  - `GET /conta/estado` com `liberado=false` → ambiente em preparação; com `encerrado=true` → acesso terminou.
  - O login pode falhar com `acesso_expirado` ou `conta_nao_ativada`.
  - `envio_link` é segredo: nunca em log.
- **Painel:** `GET /v2/painel/resumo` traz contagens por status e criadas por dia. Serve de auditor (I10) e de termômetro de crescimento.
- **Ritmo do próprio front-end** (inferido do bundle, `refetchInterval: 3e4`): a lista, o painel e o detalhe aberto são recarregados a cada 30 s. É a referência de bom cliente do incremental: ~10 s com a nossa interface aberta equivale a ~3 abas do portal.
- **Limite e falhas:**
  - Cabeçalhos `X-RateLimit-*` nas rotas `/v2`. **O valor mudou durante a semana:** 20 às 19:30 e **40** às 21:20 de 04/12 (observado). O limite é sempre lido dos cabeçalhos, nunca fixado no código.
  - <a id="limite-de-requisições"></a>**Como a cota funciona** (sonda de 06/12, ~50 leituras de detalhe com o coletor parado): o `Reset` vale **~1,5 s por pedido usado** (1 usado → 2 s; 10 → 15 s; 15 → 23 s) e é o tempo até a cota encher de novo, não a contagem regressiva de uma janela fixa (observado). Pedindo 1 a cada 3 s, `Remaining` sobe 1 a cada 3 s; pedindo 1 por segundo, cai: a cota se recompõe a **~0,67 por segundo, ~40 por minuto** (inferido: um balde ou janela deslizante de 60 s). Confere com o ensaio do zero: 3.268 requisições ÷ 0,67/s = 82 min, medidos 83. A leitura anterior ("janela de 2 a 13 s") era nossa: o `Reset` só parecia uma janela porque usávamos pouco da cota.
  - 429 → "Muitas consultas em sequência" (texto do bundle; nunca recebido).
  - 503 em HTML = manutenção (inferido do bundle).
  - **500 `erro_interno` intermitente** (observado): duas falhas seguidas, e a mesma consulta funcionou 90 s depois.
- **Versões:** só existe a `/v2` das rotas de dados; `/v1` e `/v3` respondem 404 (validado, sonda de versões). **Rota inexistente** responde `{"detail": "Not Found"}`, sem cabeçalhos de limite, diferente do envelope de erro da aplicação (`{"erro", "mensagem"}`). Nenhum cabeçalho `Deprecation`/`Sunset` observado.
- **Volume:** ver [`../modelo/carga.md`](../modelo/carga.md).

## Bom cliente

- Nunca provocar 429, enumerar códigos de rastreio, usar `por_pagina` extremo ou testar rotas que o front-end não usa (ex.: `/v1`). Isso parece exploração, e a equipe observa o tráfego.
- Toda requisição passa pelo limitador (ver [`sincronizacao.md`](sincronizacao.md)).
- `X-RC-Client: portal-web/3.4.1` (obrigatório) e **`User-Agent` próprio** (`rotacerta-sync/0.1`, sem dados pessoais), com a decisão explicada no README: a identificação honesta fica no `User-Agent`, que o portal não verifica.
