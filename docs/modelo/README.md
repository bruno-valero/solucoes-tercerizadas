# Modelo formal

O comportamento do portal, transformado em estruturas verificáveis. Cada arquivo trata de um assunto e pode ser lido sozinho.

| Arquivo | Conteúdo | Leia quando |
|---|---|---|
| [`estados.md`](estados.md) | Máquina de estados da entrega (status × tipo da última ocorrência) | ao mostrar status na interface ou entender o domínio |
| [`rotas.md`](rotas.md) | Grafo de dependência entre as rotas do portal e proveniência das informações | ao tratar falhas por rota ou a saúde da sincronização |
| [`invariantes.md`](invariantes.md) | Invariantes I1–I11, separadas em **sincronização** (fidelidade da cópia) e **domínio** (regras de negócio), com os fatos verificados nas amostras e na base real | ao escrever o coletor ou os testes de cenário |
| [`paginacao.md`](paginacao.md) | Princípio de paginação e as ressalvas provadas no portal falso | ao ler a lista do portal (fase A, incremental, varredura) |
| [`carga.md`](carga.md) | Volume, limites e tempos estimados | ao dimensionar ritmo, filas e a demo |
| [`incertezas.md`](incertezas.md) | **Registro de incertezas:** o que ainda não se sabe, a regra de decisão e o tratamento de cada item | antes de depender de algo não observado, e na etapa 8 (medições) |

**Origem de cada afirmação**, em todos os arquivos:
- **observada:** vista nas respostas reais de `amostras-api/` (62 entregas distintas, cobrindo os 8 status) ou na base real sincronizada (05/12: 2.015 entregas e 10.254 ocorrências, lidas por consultas ao nosso banco);
- **validada:** confirmada de propósito no lote de validação (`amostras-api/validacao/`);
- **inferida:** deduzida do front-end (`bundle/`), sem resposta real;
- **hipótese:** plausível, ainda sem prova. Toda hipótese tem uma entrada em [`incertezas.md`](incertezas.md).

As invariantes de **sincronização** viram verificações no coletor e são o critério dos testes de cenário contra o portal falso. As de **domínio** são conhecimento sobre o negócio: a sincronização não as usa (ver [`invariantes.md`](invariantes.md)).
