# Interface

Os dados vêm só do nosso banco, pela API ([`arquitetura.md`](arquitetura.md)). A tradução dos status em rótulos amigáveis acontece só aqui ([`../modelo/estados.md`](../modelo/estados.md)).

| Decisão | Motivo |
|---|---|
| Lista com filtro por status, paginação e busca (código, nota fiscal, pedido, destinatário); ordenação e 20 por página como o portal. **Valores do filtro de status vindos do banco**, não de uma lista fixa | Requisito; comparação lado a lado com o portal; status novo aparece sozinho |
| **Atualização automática** (polling da API a cada 3–5 s, apoiado no índice de `sincronizado_em`) e "sincronizado há X s" | "Tempo próximo ao real" diante da equipe |
| Ao abrir o detalhe de uma entrega com histórico pendente, a interface **pede o detalhe com prioridade máxima** (fila no banco, prioridade 0) e mostra "buscando…". Enquanto isso, destaca a `ultima_ocorrencia` da lista com "atualizando" | Na demo, nenhuma entrega aberta fica com o histórico velho; a carga longa não aparece como erro |
| Entregas `ausente_no_portal` escondidas por padrão, com filtro próprio | Contagem e paginação iguais às do portal |
| Avisos por entrega: "histórico atualizando", "formato inesperado no campo X", "ausente no portal" | Feedback gradual, sem esconder problemas |
| Página **"Sincronização"**: modo do coletor, último ciclo, saúde por rota, fila e progresso da carga, históricos pendentes, contagem local × `painel/resumo`, entregas ausentes e com formato inesperado, contadores de requisições e logins | Prova ao vivo; complementa os logs |
