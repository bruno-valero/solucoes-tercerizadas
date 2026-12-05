# Sincronização (coletor)

Base teórica: [`../modelo/paginacao.md`](../modelo/paginacao.md) (como ler a lista sem pular entregas) e [`../modelo/invariantes.md`](../modelo/invariantes.md) (o que o coletor verifica). Antes de depender de algo não observado, consultar o [registro de incertezas](../modelo/incertezas.md).

## Sessão e conta

| Decisão | Motivo |
|---|---|
| **Sessão persistida no Postgres** (`sessao_portal`): `rc_rt` e JWT, nunca em log. **O cookie novo é gravado a cada renovação**, na mesma operação | Reinícios não gastam login; a renovação invalida o cookie anterior, então perder o novo significa perder a sessão |
| Renovação sob **lock**; login só se a renovação falhar; relogin com backoff respeitando `limite_excedido` (`login_bloqueado_ate`); **contador e orçamento de logins** no log | O limite do login pode bloquear justamente na demo |
| `/conta/estado` com `liberado=false`, `encerrado=true` ou login `acesso_expirado` → **modo de espera**: consulta `/conta/estado` a cada ~60 s **com a sessão existente** (renovando, sem novo login; a rota exige sessão); se não houver sessão válida, tenta login raramente, dentro do orçamento e respeitando `login_bloqueado_ate`; mostra o estado na interface e retoma sozinho. **O processo nunca sai** | A equipe pode alternar esses estados; sair causaria laço de reinício e de logins |
| Navegador e coletor ao mesmo tempo: nenhuma política especial | Um segundo login não derruba a sessão anterior (validado) |
| **Guardas de partida**, antes de qualquer requisição: advisory lock próprio (chave diferente da do migrador); identidade do portal (URL e login) checada de forma atômica contra a gravada no banco; credenciais vazias → modo `parado` | Nunca dois coletores; nunca misturar a base do real com a do falso; nunca gastar login com credencial vazia |

## Escalonador e limitador

| Decisão | Motivo |
|---|---|
| **Um único escalonador** com **concorrência 1** e um **limitador global** (balde de tokens com taxa ≤ 50% do limite **lido dos cabeçalhos**; respeita `Retry-After`, depois `X-RateLimit-Reset`, depois backoff exponencial). Toda requisição passa por ele. **Timeout** por requisição. **5xx: retentar com backoff** e degradar a saúde da rota | Ordem de aplicação garantida; `Remaining` coerente; bom cliente; o limite já mudou de 20 para 40; 500 intermitente observado |
| Prioridades: **detalhe pedido pela interface** > **incremental** (lista) > detalhes de mudanças > detalhes de não finais (mais recentes primeiro) > detalhes de finais > reconciliação. A fila de detalhes (`fila_detalhes`, prioridades 0–4) é deduplicada por código: pedido repetido eleva a prioridade, não duplica | O que a equipe olha vem primeiro; o incremental nunca espera a carga |
| Detalhe com falha: tentativas limitadas com backoff, depois estado `esgotada` (reaberto se a entrega mudar de novo ou a interface pedir); 404 → candidata a ausente | Itens problemáticos não consomem o orçamento para sempre |

## Leitura da lista

| Decisão | Motivo |
|---|---|
| Paginação usa o `por_pagina` e o `total_paginas` **devolvidos na resposta** | O portal recorta `por_pagina` em silêncio para 50 |
| **Fase A (carga inicial):** `ordenar=-criado_em`, `por_pagina` máximo aceito, dedupe. Lê `total` no início. A fase A é uma varredura com `varredura_id`; **autoverificação:** códigos distintos vistos nela ≥ `total` e soma do `painel/resumo`; se faltar, faz passada complementar. Offset e "fase A concluída" persistidos; reinício retoma o offset (o upsert torna seguro refazer páginas) | Princípio de paginação; critério explícito de "carga completa"; reinício definido |
| **Fase B (históricos):** a fila de detalhes, por prioridade; roda junto com o incremental | O histórico só existe no detalhe (~1 requisição por entrega) |
| **Incremental:** no ritmo da linha seguinte, `ordenar=-atualizado_em` da página 1 em diante até achar item com `atualizado_em < marca − margem`; dedupe; a marca avança para o maior `atualizado_em` visto, **limitada pelo relógio do portal** (cabeçalho `Date`). `atualizado_desde = marca − margem` (validado: inclusivo) reduz as páginas lidas | Princípio de paginação; a margem cobre empates, gravação atrasada e datas um pouco retroativas; data futura não cega o incremental; tráfego ocioso baixo |
| **Ritmo adaptativo do incremental** (decisão do candidato): **~30 s em repouso** (o próprio front-end do portal recarrega a lista a cada 30 s); **~10 s** quando a interface está aberta (sinal `atividade_interface.ativa_em`, gravado pela API) ou houve mudança nos últimos ~2 min; **nunca menos de 10 s** entre ciclos, por mais que a interface peça; jitter. O intervalo é uma política isolada e configurável. A interface continua lendo o nosso banco a cada 4 s, sem custo para o portal | Bom cliente: nunca mais que ~3 abas do próprio portal; a base se mantém em dia sozinha (o desafio pede) e os logs mostram o coletor vivo mesmo sem ninguém na tela |
| **Margem** inicial de alguns minutos, calibrada pelo atraso de visibilidade medido na **etapa 8** | Valor fundamentado em medição, não em chute |

## Gravação e histórico

| Decisão | Motivo |
|---|---|
| Com concorrência 1, as respostas são aplicadas na ordem. Se `atualizado_em` regredir, o detalhe é buscado de novo; **confirmada a regressão, o portal vence** e o log registra | Resolve a tensão entre "não regredir por erro" e "o portal é a fonte da verdade" |
| **Histórico** substituído por inteiro a cada detalhe, na **mesma transação** da entrega. `historico_ate` = `atualizado_em` do detalhe aplicado. **Pendente** se `atualizado_em ≠ historico_ate` **ou** se a `ultima_ocorrencia` da lista for diferente da última guardada. Histórico novo **menor** que o guardado: grava e alerta (I8) | Atomicidade; não depende só da I4 |
| **`sincronizado_em` muda só quando a gravação altera algo visível**: `hash_lista`, o histórico ou os avisos (`historico_pendente`, `formato_inesperado`, `ausente_no_portal`). Uma releitura sem mudança (fase A, varredura, margem do incremental) atualiza só `visto_em` e `visto_varredura`. Coberto por teste do coletor | A interface destaca as linhas e mostra "última alteração" por esta coluna: atualizada a cada leitura, uma varredura acenderia a página inteira; esquecida no upsert, nada se destacaria (revisão da etapa 10) |
| **O coletor verifica só as invariantes de sincronização** (grupo S de [`invariantes.md`](../modelo/invariantes.md)): fidelidade da cópia. As de domínio (status × última ocorrência, `entregue_em`, estados finais, valores estranhos) **não geram alerta** | Decisão do candidato: a sincronização é infraestrutura; julgar se um dado faz sentido é da camada de domínio |

## Mudança técnica no portal

| Decisão | Motivo |
|---|---|
| Prefixo das rotas de dados (`/v2`) e `X-RC-Client` configuráveis por variável de ambiente | Se a versão mudar na demo: conferir no navegador, ajustar o `.env` e reiniciar (a sessão está guardada) |
| **Indisponibilidade** (rede, timeout, 5xx, 503 HTML, 429) continua sendo só saúde da rota. **Mudança técnica provável** = a aplicação responde, mas diz que o nosso jeito de pedir não vale mais, de forma persistente: `400 cliente_nao_suportado`; `{"detail": "Not Found"}` numa rota de dados que já funcionou; 200 sem `itens`/`total`; a maioria dos itens violando o contrato no mesmo campo. Exige **3 ciclos seguidos em ≥ 1 min com outras rotas saudáveis**. `Deprecation`/`Sunset` → aviso antecipado | Separar "fora do ar" (passa sozinho) de "mudou" (precisa de estudo), sem alarme falso |
| Mudança técnica → alerta `mudanca_no_portal` no banco (rota, status, código, evidência, desde quando) e **faixa em todas as telas** da interface: os dados podem estar desatualizados desde HH:MM; some quando a rota volta a funcionar | Decisão do candidato: a equipe vê na hora que algo estrutural mudou, e o dado velho não se passa por atual |

## Reconciliação

| Decisão | Motivo |
|---|---|
| Varredura periódica completa por `-criado_em` (período pelo orçamento medido; ~15–30 min no modo demo), comparando o **hash dos campos do contrato** (`hashEntregaLista` em `packages/contratos`: só os campos de `EntregaResumo`, incluindo `ultima_ocorrencia`, com chaves ordenadas); divergência → detalhe (prioridade 4) | Pega mudanças sem ocorrência e ocorrências retroativas |
| Campos desconhecidos ficam só no JSON bruto, fora do hash; **o bruto vem sempre da lista**, e o detalhe só troca o histórico | Um campo novo no portal ou uma reordenação de chaves não mudam o hash de todas as entregas (o que pediria ~3 mil detalhes de uma vez) |
| Uma entrega só vira `ausente_no_portal` se faltar numa **varredura completa sem erro** **e** o detalhe devolver **404**; volta ao normal se reaparecer | Remoções sem falso alarme na frente da equipe |
| Contagens contra `painel/resumo` (I10) só alertam após divergência em **2 ciclos seguidos** (`contagem_divergente_ciclos`) | Mudanças entre as duas leituras são normais |
