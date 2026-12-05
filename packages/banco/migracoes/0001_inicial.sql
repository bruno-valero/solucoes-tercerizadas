-- 0001: schema inicial. Contrato entre o coletor (escreve) e a API (lê).
-- Decisões de origem: docs/plano.md ("Sincronização", "Dados e validação") e docs/modelo.md.

-- ---------------------------------------------------------------------------
-- Entregas: uma linha por código de rastreio (I1), no estado mais recente do portal.
-- Só codigo_rastreio e atualizado_em são obrigatórios: um item que não passa no schema
-- completo ainda é gravado (bruto + campos válidos) e marcado formato_inesperado.
-- ---------------------------------------------------------------------------
CREATE TABLE entregas (
  codigo_rastreio      text PRIMARY KEY,

  -- Campos do portal, tipados. Nulos só quando o portal não os enviou num formato válido.
  nota_fiscal          text,
  pedido_cliente       text,
  destinatario_nome    text,
  destinatario_cidade  text,
  destinatario_uf      text,
  origem_cidade        text,
  origem_uf            text,
  peso_kg              numeric,          -- numeric, nunca float (dinheiro e peso)
  volumes              integer,
  valor_mercadoria     numeric,
  valor_frete          numeric,
  status               text,             -- gravado literalmente, como o portal informa (I2)
  previsao_entrega     date,
  entregue_em          timestamptz,
  criado_em            timestamptz,      -- "quando a entrega foi registrada" (portal)
  atualizado_em        timestamptz NOT NULL, -- "quando foi atualizada" (portal)
  ultima_ocorrencia    jsonb,            -- {tipo, descricao, local, ocorrido_em}, vinda da lista

  -- Verdade bruta: o JSON mais recente recebido do portal, com campos desconhecidos preservados.
  bruto                jsonb NOT NULL,
  hash_bruto           text NOT NULL,    -- hash do bruto normalizado (reconciliação)

  -- Frescor e qualidade (feedback gradual na interface)
  sincronizado_em      timestamptz NOT NULL DEFAULT now(), -- última gravação vinda do portal
  historico_ate        timestamptz,      -- atualizado_em do detalhe aplicado; pendente se ≠ atualizado_em
  historico_sincronizado_em timestamptz,
  formato_inesperado   boolean NOT NULL DEFAULT false,
  campos_invalidos     text[] NOT NULL DEFAULT '{}',
  ausente_no_portal    boolean NOT NULL DEFAULT false, -- só após varredura completa sem erro + 404
  ausente_desde        timestamptz
);

CREATE INDEX entregas_status_idx        ON entregas (status);
CREATE INDEX entregas_criado_em_idx     ON entregas (criado_em DESC);
CREATE INDEX entregas_atualizado_em_idx ON entregas (atualizado_em DESC);
CREATE INDEX entregas_nota_fiscal_idx   ON entregas (nota_fiscal);
CREATE INDEX entregas_historico_pendente_idx ON entregas (codigo_rastreio)
  WHERE historico_ate IS DISTINCT FROM atualizado_em;

-- ---------------------------------------------------------------------------
-- Histórico de ocorrências: substituído por inteiro a cada detalhe, na mesma transação
-- que atualiza a entrega (o portal é a fonte da verdade; cobre correções retroativas).
-- O portal não fornece id de ocorrência: a ordem no histórico (seq) é a identidade.
-- ---------------------------------------------------------------------------
CREATE TABLE ocorrencias (
  codigo_rastreio  text NOT NULL REFERENCES entregas (codigo_rastreio) ON DELETE CASCADE,
  seq              integer NOT NULL,     -- posição no histórico do portal (0 = entrega_registrada)
  tipo             text,
  descricao        text,
  local            text,
  ocorrido_em      timestamptz,
  bruto            jsonb NOT NULL,
  PRIMARY KEY (codigo_rastreio, seq)
);

-- ---------------------------------------------------------------------------
-- Fila de detalhes (históricos a buscar). Deduplicada por código: um pedido repetido
-- só eleva a prioridade (menor número = mais urgente). Sobrevive a reinícios.
--   0 = pedido pela interface (sob demanda)
--   1 = mudança vista pelo incremental
--   2 = entrega não final (carga inicial)
--   3 = entrega final (carga inicial)
--   4 = divergência da reconciliação
-- ---------------------------------------------------------------------------
CREATE TABLE fila_detalhes (
  codigo_rastreio      text PRIMARY KEY,
  prioridade           smallint NOT NULL,
  motivo               text NOT NULL,
  solicitado_em        timestamptz NOT NULL DEFAULT now(),
  tentativas           integer NOT NULL DEFAULT 0,
  proxima_tentativa_em timestamptz NOT NULL DEFAULT now(),
  ultimo_erro          text
);

CREATE INDEX fila_detalhes_ordem_idx ON fila_detalhes (prioridade, proxima_tentativa_em, solicitado_em);

-- ---------------------------------------------------------------------------
-- Sessão com o portal (linha única). Persistida para que reinícios não gastem login;
-- o cookie é regravado a cada renovação, porque o portal invalida o anterior.
-- Nunca deve aparecer em log nem ser exposta pela API.
-- ---------------------------------------------------------------------------
CREATE TABLE sessao_portal (
  id            smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cookie_rt     text,
  access_token  text,
  expira_em     timestamptz,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Estado do coletor (linha única): modo, checkpoints e contadores. Lido pela
-- página "Sincronização"; permite retomar a fase A e o incremental após reinício.
-- ---------------------------------------------------------------------------
CREATE TABLE estado_coletor (
  id                       smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  modo                     text NOT NULL DEFAULT 'iniciando', -- iniciando | carga | operando | espera | parado
  motivo_modo              text,                -- ex.: "conta encerrada em ...", "ambiente em preparação"
  fase_a_concluida         boolean NOT NULL DEFAULT false,
  fase_a_pagina            integer NOT NULL DEFAULT 0,        -- última página concluída
  fase_a_total_inicial     integer,
  fase_a_iniciada_em       timestamptz,         -- relógio do portal (cabeçalho Date)
  marca_incremental        timestamptz,         -- maior atualizado_em visto, limitado ao relógio do portal
  ultimo_ciclo_em          timestamptz,
  ultima_reconciliacao_em  timestamptz,
  conta_estado             jsonb,               -- última resposta de /conta/estado (sem envio_link)
  painel_resumo            jsonb,               -- última contagem do portal, para auditoria (I10)
  contadores               jsonb NOT NULL DEFAULT '{}', -- requisicoes, logins, renovacoes, erros_429, erros_5xx...
  atualizado_em            timestamptz NOT NULL DEFAULT now()
);

INSERT INTO estado_coletor (id) VALUES (1);

-- ---------------------------------------------------------------------------
-- Saúde por rota do portal (feedback gradual; ver grafo de dependência em docs/modelo.md).
-- ---------------------------------------------------------------------------
CREATE TABLE saude_rotas (
  rota                 text PRIMARY KEY,   -- login | renovar | conta | lista | detalhe | painel
  estado               text NOT NULL DEFAULT 'desconhecido', -- ok | lenta | limitada | falhando | desconhecido
  desde                timestamptz NOT NULL DEFAULT now(),
  ultimo_sucesso_em    timestamptz,
  ultima_falha_em      timestamptz,
  falhas_consecutivas  integer NOT NULL DEFAULT 0,
  ultimo_erro          text,
  latencia_ms          integer
);

-- ---------------------------------------------------------------------------
-- Alertas: anomalias detectadas pelas invariantes (transição desconhecida, regressão de
-- atualizado_em, histórico encolhido, formato inesperado, divergência de contagem...).
-- Não é log: só o que a interface precisa mostrar ao usuário.
-- ---------------------------------------------------------------------------
CREATE TABLE alertas (
  id               bigserial PRIMARY KEY,
  ocorrido_em      timestamptz NOT NULL DEFAULT now(),
  tipo             text NOT NULL,
  codigo_rastreio  text,
  detalhes         jsonb NOT NULL DEFAULT '{}'
);

CREATE INDEX alertas_recentes_idx ON alertas (ocorrido_em DESC);
