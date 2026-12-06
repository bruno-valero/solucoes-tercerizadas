# Plano de trabalho

Revisão 12 — 2026-12-06 (Brasília). Documento vivo, dividido por assunto para que cada leitor (o candidato ou um agente) abra só a parte de que precisa.

## Contexto e prazos

Desafio em [`desafio.md`](../../desafio.md). **Acesso ao portal até terça 08/12 07:00; envio do repositório até 08/12 11:00.** Depois que o acesso fecha, nada mais pode ser validado contra o portal real; a partir daí, só correções triviais e documentação.

Tudo deve ser revisado e entendido pelo candidato: na demo, ele precisa explicar com as próprias palavras. Por isso o plano prefere poucos mecanismos, cada um com o seu motivo.

## Onde está cada coisa

| Arquivo | Conteúdo | Leia quando |
|---|---|---|
| [`etapas.md`](etapas.md) | Sequência de etapas por dependência e o estado de cada uma, revisões a cada entrega, orçamento de cargas, caminho mínimo, decisões do candidato | para saber o que já foi feito, o próximo passo e quando há revisão |
| [`portal.md`](portal.md) | O que se sabe do portal (validado) e as regras de bom cliente | antes de escrever código que fala com o portal |
| [`arquitetura.md`](arquitetura.md) | Arquitetura, bibliotecas, Docker Compose e Makefile | ao mexer em infraestrutura, Docker ou Makefile |
| [`sincronizacao.md`](sincronizacao.md) | Sessão e conta, escalonador e limitador, fase A, incremental, histórico, reconciliação | nas etapas do coletor (6, 7, 9) |
| [`dados.md`](dados.md) | Validação, gravação, sincronização × domínio, segredos | no coletor e na API |
| [`interface.md`](interface.md) | Lista, detalhe, atualização automática, Sincronização e painel próprio | nas etapas 10 e 10a |

Documentos relacionados:
- [`../modelo/`](../modelo/README.md): o modelo formal (estados, rotas, invariantes, paginação, carga, **registro de incertezas**);
- [`../jornada.md`](../jornada.md): o diário cronológico da interação humano–IA;
- [`../plans/09-reconciliacao.md`](../plans/09-reconciliacao.md): o plano específico da etapa 9 (o único em `../plans/`);
- [`../demo.md`](../demo.md): o roteiro da demonstração; [`../dominio.md`](../dominio.md): o DDD estratégico;
- [`../../README.md`](../../README.md): documento vivo para quem avalia, atualizado a cada etapa concluída.

## Revisões deste plano

| Rev. | O que mudou |
|---|---|
| 1 | Primeira crítica independente (Sonnet) |
| 2 | Sonnet × Opus: ordem crescente com offset pula itens |
| 3 | Haiku × Sonnet × Opus: erro factual "20/20"; incremental decrescente; detalhe sob demanda; marca limitada pelo relógio do portal |
| 4 | Simplificação: limitador único no lugar de percentuais adaptativos; paginação unificada num só princípio |
| 5 | Resultados do lote de validação |
| 6 | Onda 1 e correções do ponto de controle 1 |
| 7 | Fechamento do ponto de controle 1 |
| 8 | Divisão em pastas; registro de incertezas; invariantes separadas em sincronização × domínio; auditoria de redundâncias e contradições |
| 9 | Coletor em duas entregas (6a; 6b com a etapa 7) e revisão dos três modelos a cada entrega |
| 10 | Decisões do candidato após a revisão da 6b e critério de aceite da etapa 7. Ver [diário](../jornada.md#25-revisão-da-6b-e-decisões-do-candidato) |
| 11 | Complemento de interface pedido pelo candidato após testar a aplicação. Ver [diário](../jornada.md#27-uso-da-interface-durante-a-sincronização) |
| 12 | Ensaio do zero; o limite do portal é uma cota que se recompõe, não uma janela; revisão geral e passada de documentação. Ver [diário](../jornada.md#33-o-ritmo-dos-históricos-é-o-teto-do-portal) |
