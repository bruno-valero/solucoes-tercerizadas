-- 0003: reconciliação completa (etapa 9; docs/plans/09-reconciliacao.md).
-- Contrato entre o coletor (escreve o estado da varredura) e a API (lê o estado e grava o
-- pedido de "reconciliar agora").

-- Estado próprio da varredura de reconciliação (a fase A tem o seu em fase_a_*).
-- Já existiam: varredura_id, varredura_offset, varredura_iniciada_em, ultima_reconciliacao_em,
-- painel_por_status, contagem_divergente_ciclos. varredura_teve_erro deixa de cancelar a
-- varredura (uma página que falha é retomada no mesmo offset).
ALTER TABLE estado_coletor
  -- null = nenhuma varredura de reconciliação em andamento.
  ADD COLUMN varredura_etapa text
    CHECK (varredura_etapa IN ('lendo', 'candidatas', 'painel')),
  ADD COLUMN varredura_total_inicial integer CHECK (varredura_total_inicial >= 0),
  ADD COLUMN varredura_passadas_complementares integer NOT NULL DEFAULT 0
    CHECK (varredura_passadas_complementares >= 0),
  -- Última divergência encontrada com o painel ({status: diferença}); o alerta exige a MESMA
  -- divergência em duas varreduras seguidas.
  ADD COLUMN contagem_divergencia_anterior jsonb,
  -- Resumo da última varredura concluída, para a interface (entregas, divergências,
  -- candidatas, ausentes marcadas, painel confere).
  ADD COLUMN ultima_reconciliacao_resumo jsonb;

-- Pedido de "reconciliar agora", gravado só pela API (como ativa_em). O coletor começa uma
-- varredura no próximo passo se o pedido for mais novo que o início da última varredura.
ALTER TABLE atividade_interface
  ADD COLUMN reconciliar_pedido_em timestamptz;
