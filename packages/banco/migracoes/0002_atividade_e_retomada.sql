-- A versão de desenvolvimento da 6b já incluía esta tabela na migração inicial.
CREATE TABLE IF NOT EXISTS atividade_interface (
  id         smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  ativa_em   timestamptz
);

INSERT INTO atividade_interface (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE estado_coletor
  ADD COLUMN fase_a_passadas_complementares integer NOT NULL DEFAULT 0
  CHECK (fase_a_passadas_complementares >= 0);

UPDATE estado_coletor SET fase_a_passadas_complementares = 1 WHERE fase_a_complementar;

ALTER TABLE fila_detalhes ADD COLUMN regressao_atualizado_em timestamptz;
