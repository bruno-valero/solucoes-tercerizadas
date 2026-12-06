-- 0004: estado da reconciliação que precisa sobreviver a um reinício (revisão da etapa 9).
-- As migrações anteriores não são editadas (o migrador confere o checksum); comentários que ficaram
-- desatualizados nelas são corrigidos aqui com COMMENT ON.

ALTER TABLE estado_coletor
  -- Resultado da autoverificação da leitura da varredura em curso: null enquanto lê; true = todas as
  -- páginas e códigos distintos ≥ total; false = faltou mesmo depois das passadas complementares
  -- (nenhuma ausência é marcada). Gravado no fim da leitura, lido de volta num reinício.
  ADD COLUMN varredura_completa boolean,
  -- Quando a última varredura foi descartada (passou do tempo máximo sem concluir). A próxima espera
  -- o intervalo a partir daqui, também depois de um reinício.
  ADD COLUMN varredura_descartada_em timestamptz;

COMMENT ON COLUMN entregas.historico_pendente IS
  'Mantido pelo coletor: atualizado_em ≠ historico_ate OU a ultima_ocorrencia da lista não está no histórico guardado (o histórico é guardado em ordem cronológica; a última anunciada pode ser uma retroativa).';
COMMENT ON COLUMN estado_coletor.ultima_reconciliacao_em IS
  'Fim da última varredura de reconciliação concluída (leitura completa ou não: ver ultima_reconciliacao_resumo.completa). Descartadas não contam (varredura_descartada_em).';
COMMENT ON COLUMN estado_coletor.varredura_teve_erro IS
  'Não usado desde a etapa 9: uma página que falha é retomada no mesmo offset, sem cancelar a varredura.';
