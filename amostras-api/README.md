# Amostras da API do portal

Respostas reais da API do portal RotaCerta (`/api/_/...`), salvas para estudar o formato dos dados e para servir de fixtures de teste sem gerar tráfego no portal.

Cada arquivo `.json` guarda `status`, cabeçalhos relevantes e `corpo`. **Segredos redigidos:** tokens de acesso e o link de envio do repositório aparecem como `<REDIGIDO>`; cookies nunca são gravados.

| Grupo | Origem | O que contém |
|---|---|---|
| Arquivos nesta pasta | Exploração inicial (04/12, ~19:25–19:42) | Uma amostra de cada rota usada pelo front-end: login, renovação, estado da conta, perfil, envio, painel, listas e detalhes de entregas (entregue, devolvida, cancelada, com ocorrência) e um 404 |
| [`validacao/`](validacao/) | Lote de validação (04/12, ~21:15–21:30) | Respostas que esclareceram ordenação, filtro de mudanças, tamanho de página, sessão e identificação do cliente. **Veja o [relatório](validacao/README.md)** |

Todas as amostras da pasta principal são validadas contra os schemas Zod com `pnpm verificar-amostras`.
