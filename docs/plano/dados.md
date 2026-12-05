# Dados e validação

O schema do banco está nas [migrações SQL](../../packages/banco/migracoes/). Os schemas Zod do portal ficam em [`packages/contratos/src/portal.ts`](../../packages/contratos/src/portal.ts).

| Decisão | Motivo |
|---|---|
| **Sincronização × domínio** (decisão do candidato): em relação ao negócio logístico, a sincronização é infraestrutura e grava o que o portal manda (neste app ela é o subdomínio core; decisão C1 em [`../dominio.md`](../dominio.md)). Julgar se um dado faz sentido (frete negativo, transição de status estranha) é regra de negócio, de uma camada de domínio; aqui fica fora do escopo e aparece nos próximos passos do README | O banco é a cópia do portal; misturar julgamento de negócio na cópia a tornaria menos fiel |
| Validação **item por item** com Zod. Só `codigo_rastreio` é obrigatório. Quebra de **formato** (tipo errado, data fora do padrão, `atualizado_em` ausente): o **JSON bruto** é gravado, os campos tipados que falharam **mantêm o valor anterior** (nulos se a entrega é nova), a entrega fica marcada `formato_inesperado` com a lista de campos, e há aviso no log e na interface. A marca some quando o item voltar correto. **Um item nunca derruba a página nem o ciclo** | "Não deve quebrar" sem esconder a quebra de contrato |
| Valor estranho num formato válido (ex.: frete negativo) é gravado como veio, sem marca | É assunto de domínio, não de formato |
| Envelope inesperado (sem `itens` ou `total`) → falha da rota: saúde degradada e backoff | Distingue item ruim de rota ruim |
| JSON bruto guardado, com os campos desconhecidos; enums abertos | Preserva informação nova e o texto original das datas |
| `CHECK`s no banco **só no que o nosso código escreve** (contadores, offsets, coerência como `ausente_no_portal ⇔ ausente_desde`); **nunca em dado do portal** | O banco só saberia recusar a gravação: um bug do coletor vira erro visível, e um dado estranho do portal não faz a entrega ficar velha ou se perder |
| Status **gravado literalmente**; rótulos amigáveis só na interface | "Guarde o status como o portal informa" |
| `numeric` para dinheiro e peso; `timestamptz` para datas; `date` lido como texto | Float acumula erro; fuso explícito; `previsao_entrega` não aparece um dia antes |
| Nunca registrar token, cookie, senha ou `envio_link`; `.gitignore` cobre `.env` e `.env.*`, exceto `.env.example` | Credenciais fora do código e dos logs |
| Sessão do portal e contagem do painel persistidas, embora o desafio diga que não é necessário guardar sessões nem indicadores | A sessão evita gastar login a cada reinício; a contagem serve só para auditoria (I10). Justificar no README |
