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
| Janela do limite (fixa ou deslizante; por token ou por conta) | hipótese | nada, porque usamos ≤ 50% do limite lido | 2, 3 | Observar os cabeçalhos na etapa 8, sem saturar | aberta |
| Atraso de visibilidade (`buscado_em − atualizado_em`) | hipótese | o incremental pode pular itens | 3 | Margem de sobreposição; medir na etapa 8 e calibrar | aberta |
| Mudança sem avanço de `atualizado_em` (exceção à I4) | hipótese | o incremental não vê a mudança | 2, 3 | A reconciliação por hash cobre; na etapa 8, reler ~10 entregas após ~30 min e comparar o hash | aberta |
| Ocorrência com data retroativa (`atualizado_em` é horário de negócio) | hipótese | o incremental não vê a mudança | 2 | Margem + reconciliação; o falso injeta `ocorrencia_retroativa` | aberta |
| Data futura em `atualizado_em` | hipótese | a marca do incremental salta à frente e o cega | 2 | Marca limitada pelo relógio do portal (cabeçalho `Date`); o falso injeta `ocorrencia_futura` | aberta |
| Empates de `atualizado_em`/`criado_em` com ordem instável | observada: 2 pares em `atualizado_em` e 2 em `criado_em` entre 2.015 entregas reais (05/12); a ordem dentro do empate não foi observada | saltos na paginação | 2 | Autoverificação contra `total` + passadas complementares + reconciliação; provado no falso ([`paginacao.md`](paginacao.md)) | coberta |
| I8: o histórico só cresce | hipótese | nada: o histórico é substituído por inteiro | 1 | Grava o que vier e alerta (fidelidade) | coberta |
| I3 e I7 (histórico em ordem, começando no registro) | observada em 2.015/2.015 (05/12); **violada depois** em 33 entregas, cujo histórico chegou em ordem decrescente | o histórico ficaria guardado de trás para frente | 1 | Alertas de fidelidade; o coletor inverte a sequência só quando a ordem e os dois extremos (registro e última) correspondem (correção do Codex, jornada 27) | coberta |
| I5, I6, I9, status e tipos novos | observada em 2.015 históricos reais ([`estados.md`](estados.md)); tipos novos `destinatario_ausente` e `endereco_nao_localizado` com status não observado (três leituras); estado final nunca seguido de ocorrência | nada: enums abertos, status literal | 1 | Domínio: a sincronização não as usa ([`invariantes.md`](invariantes.md)) | coberta |
| 503 de manutenção em HTML | inferida (bundle) | erro de leitura do JSON | 2 | Tratar 503 sem exigir JSON, com retentativas | defesa testada no portal falso |
| Conta em preparação (`liberado=false`) ou encerrada (`encerrado=true`); login `acesso_expirado` | inferida (bundle) | o coletor fica no modo errado | 2 | Modo de espera, com retomada quando a conta volta a ficar liberada | defesa testada no portal falso |
| Tamanho e janela do limite de login (`limite_excedido`) | inferida (bundle) | logins gastos na demo | 4 | Sessão persistida, login raro e com orçamento, `login_bloqueado_ate` | aberta |
| Latência e vazão reais | a medir | duração da fase B | 3 | Medir na etapa 8; ajusta o ritmo e o roteiro da demo | aberta |
| Mudança de versão da API ou do cliente exigido (`X-RC-Client`) durante a demo | hipótese (só `/v2` existe hoje: `/v1` e `/v3` dão 404) | o coletor para de receber dados | 2 | Detecção de mudança técnica persistente → alerta e faixa na interface. Prefixo e cliente configuráveis por variável de ambiente | detecção testada com servidor de teste, mudança real permanece hipótese |
| Campos novos no portal | observada: `canal_venda` em todas as entregas em 05/12, ausente das listas de 04/12 | nada: guardado só no bruto, fora do hash | 1 | Parse tolerante; o hash cobre só os campos do contrato | coberta |
| Como a demo acessa o portal depois que o acesso fecha | desconhecida | demo sem portal real | 2 | Melhor caso: acesso reaberto. Pior caso: modo de espera com os dados já sincronizados + contingência no portal falso (`make falso`) | coberta |
