# Registro de incertezas

O que ainda não se sabe sobre o portal, e o que se faz a respeito. Toda afirmação marcada como **hipótese** ou **inferida** em outro documento tem uma linha aqui. Atualizar quando uma medição (etapa 8) ou um teste confirmar ou derrubar um item.

## Regra de decisão

Para cada incerteza, nesta ordem:

1. **A correção da sincronização depende dela?** Se não depende, ela fica registrada como hipótese, com a defesa que a torna irrelevante. Nenhuma outra ação.
2. **Se depende,** constrói-se uma defesa que funcione nos dois casos (o pior caso), e as duas variantes são testadas no portal falso.
3. **Se a defesa tem um parâmetro que depende do valor real** (margem, ritmo), ele é medido sem provocar o portal, na etapa 8, e a defesa é calibrada.
4. **Se só dá para confirmar provocando o portal** (429, limite de login), não se confirma: fica como hipótese, documentada no README.
5. **Se não afeta nenhum requisito,** é descartada e registrada como fora do escopo.

## Incertezas

| Incerteza | Origem | Se for falsa | Regra | Tratamento | Estado |
|---|---|---|---|---|---|
| Formato do 429 e presença de `Retry-After` | inferida (bundle) | nada | 4 | O limitador usa `Retry-After`, depois `X-RateLimit-Reset`, depois backoff; o falso testa com e sem `Retry-After`. Nunca provocar 429 | aberta |
| Como a cota se recompõe (por token ou por conta) | observada (sonda de 06/12) e inferida | nada: o ritmo sai dos cabeçalhos | 2, 3 | Cota de 40; o `Reset` cresce ~1,5 s por pedido usado e é o tempo até ela encher; recomposição de ~40 por minuto ([`portal.md`](../plano/portal.md#limite-de-requisições)). O limitador, a metade da cota dividida pelo `Reset`, se estabiliza nessa vazão com metade da cota guardada. Antes lida como "janela de 2 a 13 s" (erro nosso, corrigido em 06/12). Por token ou por conta continua desconhecido e não importa | medida; defesa calibrada |
| Atraso de visibilidade (`buscado_em − atualizado_em`) | hipótese | o incremental pode pular itens | 3 | Margem de sobreposição de 300 s; medida no real (05/12): ~41 s na mediana entre a mudança e a gravação, bem dentro da margem | medida; margem mantida |
| Mudança sem avanço de `atualizado_em` (exceção à I4) | hipótese | o incremental não vê a mudança | 2, 3 | A reconciliação por hash cobre (etapa 9). No real (06/12), 2 varreduras de 2.198 entregas acharam 0 divergências de hash: nenhuma mudança silenciosa observada | coberta |
| Ocorrência com data retroativa (`atualizado_em` é horário de negócio) | hipótese | o incremental não vê a mudança | 2 | Margem + reconciliação (hash da lista e releitura das não finais); o falso injeta `ocorrencia_retroativa` e `ocorrencia_no_meio`. Retroativa no meio do histórico de uma entrega **final** fica de fora (limitação documentada no README do coletor) | coberta, com a limitação |
| Data futura em `atualizado_em` | hipótese | a marca do incremental salta à frente e o cega | 2 | Marca limitada pelo relógio do portal (cabeçalho `Date`); o falso injeta `ocorrencia_futura` | defesa testada no portal falso; não observada no real |
| Empates de `atualizado_em`/`criado_em` com ordem instável | observada: 2 pares em `atualizado_em` e 2 em `criado_em` entre 2.015 entregas reais (05/12); a ordem dentro do empate não foi observada | saltos na paginação | 2 | Autoverificação contra `total` + passadas complementares + reconciliação; provado no falso ([`paginacao.md`](paginacao.md)) | coberta |
| I8: o histórico só cresce | hipótese | nada: o histórico é substituído por inteiro | 1 | Grava o que vier e alerta (fidelidade) | coberta |
| I3 e I7 (histórico em ordem, começando no registro) | observada em 2.015/2.015 (05/12); **violada depois** em 33 entregas, cujo histórico chegou em ordem decrescente | o histórico ficaria guardado de trás para frente | 1 | O coletor ordena sempre por `ocorrido_em` (decisão do candidato, jornada 29); ordem recebida fora da cronológica vira só log e contador; alertas só para início inesperado (I7) e evento que sumiu (I8). Os 33 alertas da regra antiga foram resolvidos na partida do coletor da etapa 9 (06/12) | coberta |
| I5, I6, I9, status e tipos novos | observada em 2.015 históricos reais ([`estados.md`](estados.md)); tipos novos `destinatario_ausente` e `endereco_nao_localizado` com status não observado (três leituras); estado final nunca seguido de ocorrência | nada: enums abertos, status literal | 1 | Domínio: a sincronização não as usa ([`invariantes.md`](invariantes.md)) | coberta |
| 503 de manutenção em HTML | inferida (bundle) | erro de leitura do JSON | 2 | Tratar 503 sem exigir JSON, com retentativas; com `Retry-After` (presença também hipótese), esperar o pedido, com teto de 1 h e pausa global (revisão de 06/12). Os 500 do real não traziam o cabeçalho (sonda de 06/12); nos `503 servico_indisponivel` não se verificou: se trouxerem, cada um vira uma pausa global do tamanho pedido, em vez de ~1 s de backoff | defesa testada no portal falso |
| Conta em preparação (`liberado=false`) ou encerrada (`encerrado=true`); login `acesso_expirado` | inferida (bundle) | o coletor fica no modo errado | 2 | Modo de espera, com retomada quando a conta volta a ficar liberada | defesa testada no portal falso |
| Tamanho e janela do limite de login (`limite_excedido`) | inferida (bundle) | logins gastos na demo | 4 | Sessão persistida, login raro e com orçamento, `login_bloqueado_ate` | aberta |
| Latência e vazão reais | a medir | duração da fase B | 3 | Medida no real (06/12): a vazão é a da recomposição da cota (~0,67 requisição por segundo), não a latência (~20 ms por detalhe); uma varredura de 2.198 entregas leva de 1 a 2 min. No ensaio do zero (06/12): lista de 2.201 entregas em 1 min; 2.280 históricos em 83 min (~0,5/s, com 15% de 5xx: 505 de 3.268 requisições, ÷ 0,67/s = 82 min). Ensaio curto (07/12, código final): 2.613 entregas, lista em 1 min 13 s, históricos a ~0,4/s no início; carga completa estimada em ~110 min | medida |
| Mudança de versão da API ou do cliente exigido (`X-RC-Client`) durante a demo | hipótese (só `/v2` existe hoje: `/v1` e `/v3` dão 404) | o coletor para de receber dados | 2 | Detecção de mudança técnica persistente → alerta e faixa na interface. Prefixo e cliente configuráveis por variável de ambiente | detecção testada com servidor de teste, mudança real permanece hipótese |
| Campos novos no portal | observada: `canal_venda` em todas as entregas em 05/12, ausente das listas de 04/12 | nada: guardado só no bruto, fora do hash | 1 | Parse tolerante; o hash cobre só os campos do contrato | coberta |
| Como a demo acessa o portal depois que o acesso fecha | desconhecida | demo sem portal real | 2 | Melhor caso: acesso reaberto. Pior caso: modo de espera com os dados já sincronizados + contingência no portal falso (`make falso`) | coberta |
