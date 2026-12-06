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
| **Um único escalonador** com **concorrência 1** e um **limitador global** (intervalo de metade da cota ÷ `Reset`, **lidos dos cabeçalhos**, que em regime iguala a recomposição da cota do portal; respeita `Retry-After`, depois `X-RateLimit-Reset`, depois backoff exponencial). Toda requisição passa por ele. **Timeout** por requisição. **5xx: retentar com backoff** e degradar a saúde da rota | Ordem de aplicação garantida; `Remaining` coerente; bom cliente; o limite já mudou de 20 para 40; 500 intermitente observado |
| Prioridades por ordem: **pedido da interface**, **incremental** vencido, detalhes de mudanças, **próxima página da carga inicial**, detalhes restantes e reconciliação. A fila de detalhes é deduplicada por código, e pedido repetido pode elevar a prioridade | Decisão do candidato de disponibilizar toda a lista antes dos históricos comuns durante a carga |
| Falha do item usa retentativas com backoff, seguidas de `esgotada`. Indisponibilidade do portal, inclusive 5xx persistente, adia sem consumir uma tentativa do item. Exceções (revisão de 06/12): um detalhe que dá **5xx** três vezes seguidas **enquanto outros detalhes respondem** conta tentativa daquela entrega (timeout e rede nunca); um erro de dado do Postgres (classes 22/23) é falha do item, com alerta. A reconciliação devolve à fila até 20 esgotadas cuja última espera terminou há mais de 15 min, com uma tentativa. Conclusão, falha e adiamento conferem a versão do pedido. O 404 de entrega inexistente gera uma candidata a ausente | As retentativas preservam pedidos novos e o coletor retoma históricos depois que o portal se recupera. A prova de que a falha é da entrega é só a rota de detalhe: com ela fora (mesmo com a lista respondendo), nada esgota, porque o portal estará instável; uma entrega que falha sempre deixa de gastar cota e de segurar a carga |

## Leitura da lista

| Decisão | Motivo |
|---|---|
| Paginação usa o `por_pagina` e o `total_paginas` **devolvidos na resposta** | O portal recorta `por_pagina` em silêncio para 50 |
| **Fase A (carga inicial)** usa `ordenar=-criado_em`, `por_pagina` máximo aceito e códigos únicos. A autoverificação compara os códigos distintos vistos na varredura com o `total` do início da passada. Se faltarem códigos, executa até três passadas complementares. Offset, quantidade de passadas e conclusão ficam persistidos | A carga pode retomar após um reinício. A conferência com `painel/resumo` fica para a reconciliação da etapa 9 por decisão do candidato |
| **Fase B (históricos):** a fila de detalhes, por prioridade; roda junto com o incremental | O histórico só existe no detalhe (~1 requisição por entrega) |
| **Incremental:** no ritmo da linha seguinte, `ordenar=-atualizado_em` da página 1 em diante até achar item com `atualizado_em < marca − margem`; dedupe; a marca avança para o maior `atualizado_em` visto, **limitada pelo relógio do portal** (cabeçalho `Date`). `atualizado_desde = marca − margem` (validado: inclusivo) reduz as páginas lidas | Princípio de paginação; a margem cobre empates, gravação atrasada e datas um pouco retroativas; data futura não cega o incremental; tráfego ocioso baixo |
| **Ritmo adaptativo do incremental.** Após o fim de cada ciclo, espera **~30 s sem interface ativa** ou **~10 s** com interface ativa (`atividade_interface.ativa_em`) ou mudança nos últimos ~2 min. O mínimo de 10 s e o jitter só para cima valem também com a interface aberta | A carga e os históricos têm tempo para avançar entre ciclos lentos. A interface continua lendo o banco local a cada 4 s |
| **Margem** inicial de alguns minutos, calibrada pelo atraso de visibilidade medido na **etapa 8** | Valor fundamentado em medição, não em chute |

## Gravação e histórico

| Decisão | Motivo |
|---|---|
| Se `atualizado_em` regredir na lista, o pedido de detalhe guarda o timestamp observado. O coletor aplica a regressão quando o detalhe do mesmo código confirma esse timestamp | Uma resposta de detalhe atrasada preserva a versão mais recente já gravada |
| **Histórico** substituído por inteiro a cada detalhe, na **mesma transação** da entrega. `historico_ate` = `atualizado_em` do detalhe aplicado. **Pendente** se `atualizado_em ≠ historico_ate` **ou** se a `ultima_ocorrencia` da lista for diferente da última guardada. Histórico novo **menor** que o guardado: grava e alerta (I8) | Atomicidade; não depende só da I4 |
| **Ordem do histórico é nossa** (decisão do candidato, 05/12): o coletor grava o histórico **sempre em ordem cronológica** por `ocorrido_em`, qualquer que seja a ordem recebida; desempate estável pela ordem recebida, desfazendo antes uma sequência recebida inteira não crescente (empates não ficam trocados); `seq` = posição cronológica; o bruto de cada ocorrência é preservado. Ordem recebida diferente da cronológica **não é erro nem mudança técnica**: só log (`histórico recebido fora da ordem cronológica`) e contador `historicos_reordenados`. Alertas que ficam: histórico que não começa no registro (I7: faltam eventos) e evento guardado que **sumiu** (I8 redefinida); inserção no meio ou reordenação não é reescrita | O portal mandou históricos invertidos (33 entregas em 05/12) e pode mandar retroativas fora de lugar; a aplicação fica saudável independentemente da ordem que chega, e a detecção continua visível |
| **`sincronizado_em` muda só quando a gravação altera algo visível**: `hash_lista`, o histórico ou os avisos (`historico_pendente`, `formato_inesperado`, `ausente_no_portal`). Uma releitura sem mudança (fase A, varredura, margem do incremental) atualiza só `visto_em` e `visto_varredura`. Coberto por teste do coletor | A interface destaca as linhas e mostra "última alteração" por esta coluna: atualizada a cada leitura, uma varredura acenderia a página inteira; esquecida no upsert, nada se destacaria (revisão da etapa 10) |
| **O coletor verifica só as invariantes de sincronização** (grupo S de [`invariantes.md`](../modelo/invariantes.md)): fidelidade da cópia. As de domínio (status × última ocorrência, `entregue_em`, estados finais, valores estranhos) **não geram alerta** | Decisão do candidato: a sincronização é infraestrutura; julgar se um dado faz sentido é da camada de domínio |

## Mudança técnica no portal

| Decisão | Motivo |
|---|---|
| Prefixo das rotas de dados (`/v2`) e `X-RC-Client` configuráveis por variável de ambiente | Se a versão mudar na demo: conferir no navegador, ajustar o `.env` e recriar o coletor com `docker compose up -d coletor` (um `restart` não relê o `.env`; a sessão está guardada) |
| **Indisponibilidade** (rede, timeout, 5xx, 503 HTML, 429) continua sendo só saúde da rota. **Mudança técnica provável** = a aplicação responde, mas diz que o nosso jeito de pedir não vale mais, de forma persistente: `400 cliente_nao_suportado`; `{"detail": "Not Found"}` numa rota de dados que já funcionou; 200 sem `itens`/`total`; a maioria dos itens violando o contrato no mesmo campo. Exige **3 ciclos seguidos em ≥ 1 min com outras rotas saudáveis**. `Deprecation`/`Sunset` → aviso antecipado | Separar "fora do ar" (passa sozinho) de "mudou" (precisa de estudo), sem alarme falso |
| Mudança técnica → alerta `mudanca_no_portal` no banco (rota, status, código, evidência, desde quando) e **faixa em todas as telas** da interface: os dados podem estar desatualizados desde HH:MM; some quando a rota volta a funcionar | Decisão do candidato: a equipe vê na hora que algo estrutural mudou, e o dado velho não se passa por atual |

## Reconciliação

| Decisão | Motivo |
|---|---|
| Varredura periódica completa por `-criado_em` (a cada 15 min no modo `demo` e 30 min no `repouso`), comparando o **hash dos campos do contrato** (`hashEntregaLista` em `packages/contratos`: só os campos de `EntregaResumo`, incluindo `ultima_ocorrencia`, com chaves ordenadas); divergência → detalhe (prioridade 4) | Pega mudanças sem ocorrência e ocorrências retroativas |
| Campos desconhecidos ficam só no JSON bruto, fora do hash; **o bruto vem sempre da lista**, e o detalhe só troca o histórico | Um campo novo no portal ou uma reordenação de chaves não mudam o hash de todas as entregas (o que pediria ~3 mil detalhes de uma vez) |
| Uma entrega só vira `ausente_no_portal` se faltar numa **varredura completa sem erro** **e** o detalhe devolver **404**; volta ao normal se reaparecer | Remoções sem falso alarme na frente da equipe |
| Contagens contra `painel/resumo` (I10) só alertam após divergência em **2 ciclos seguidos** (`contagem_divergente_ciclos`) | Mudanças entre as duas leituras são normais |
