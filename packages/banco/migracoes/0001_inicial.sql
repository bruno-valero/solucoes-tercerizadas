-- 0001: schema inicial. Contrato entre o coletor (escreve) e a API (lê).
-- Decisões de origem: docs/plano/sincronizacao.md, docs/plano/dados.md e docs/modelo/.
-- Revisado nas duas rodadas do ponto de controle 1 (Haiku × Sonnet × Opus).
--
-- CHECKs só valem para o que o NOSSO código escreve (contadores, offsets, coerência entre
-- colunas). Dados do portal nunca têm CHECK: o banco só saberia recusar a gravação, e a
-- entrega ficaria velha ou se perderia. Quebra de FORMATO (ex.: valor_frete como texto) é
-- marcada formato_inesperado pela validação Zod. Valor estranho em formato válido (ex.:
-- frete negativo) é gravado como veio: julgar se faz sentido é regra de negócio (camada de
-- domínio), não da sincronização.

-- ---------------------------------------------------------------------------
-- Entregas: uma linha por código de rastreio (I1), no estado mais recente do portal.
-- Só codigo_rastreio é obrigatório: um item que não passa no schema completo ainda é
-- gravado (bruto + campos válidos) e marcado formato_inesperado, com os campos em campos_invalidos.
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
  previsao_entrega     date,             -- lido como texto pela conexão (sem deslocamento de fuso)
  entregue_em          timestamptz,
  criado_em            timestamptz,      -- "quando a entrega foi registrada" (portal)
  atualizado_em        timestamptz,      -- "quando foi atualizada" (portal); nulo só com formato_inesperado
  ultima_ocorrencia    jsonb,            -- {tipo, descricao, local, ocorrido_em}, como a lista informa

  -- Verdade bruta, com campos desconhecidos preservados. Regra de origem: o bruto vem
  -- SEMPRE da lista (incremental, fase A, varredura). O detalhe só substitui o histórico
  -- (tabela ocorrencias) e as colunas historico_*; nunca reescreve o bruto. Assim o bruto e
  -- o hash não mudam só porque a última leitura veio de outra rota.
  -- Exceção: entrega vista primeiro pelo detalhe (sob demanda) ganha um bruto provisório
  -- (o detalhe sem "ocorrencias"), substituído na próxima vez que a lista a devolver.
  bruto                jsonb NOT NULL,
  -- Impressão digital para a reconciliação: sha256 dos campos do CONTRATO (EntregaResumo),
  -- com chaves ordenadas (hashEntregaLista em @rotacerta/contratos). Campos desconhecidos
  -- ficam só no bruto: um campo novo no portal não muda o hash de todas as entregas
  -- (o que dispararia milhares de detalhes de uma vez).
  hash_lista           text NOT NULL,

  -- Avistamento (reconciliação e atraso de visibilidade)
  visto_em             timestamptz NOT NULL DEFAULT now(), -- última vez que o portal a devolveu
  visto_varredura      bigint,           -- id da última varredura completa em que apareceu

  -- Frescor e qualidade (feedback gradual na interface)
  -- Muda SÓ quando a gravação altera algo visível: hash_lista, histórico ou avisos
  -- (historico_pendente, formato_inesperado, ausente_no_portal). Releitura sem mudança
  -- atualiza só visto_em/visto_varredura. A interface destaca linhas por esta coluna.
  sincronizado_em      timestamptz NOT NULL DEFAULT now(),
  historico_ate        timestamptz,      -- atualizado_em do detalhe aplicado
  historico_sincronizado_em timestamptz,
  -- Mantido pelo coletor: atualizado_em ≠ historico_ate OU a ultima_ocorrencia da lista
  -- difere da última ocorrência guardada (não depende só da hipótese I4).
  historico_pendente   boolean NOT NULL DEFAULT true,
  formato_inesperado   boolean NOT NULL DEFAULT false,
  campos_invalidos     text[] NOT NULL DEFAULT '{}',
  ausente_no_portal    boolean NOT NULL DEFAULT false, -- só após varredura completa sem erro + 404
  ausente_desde        timestamptz,

  CONSTRAINT entregas_ausencia_coerente CHECK (ausente_no_portal = (ausente_desde IS NOT NULL)),
  CONSTRAINT entregas_formato_coerente  CHECK (formato_inesperado OR (atualizado_em IS NOT NULL AND campos_invalidos = '{}'))
);

-- Ordenações da interface com desempate estável; NULLs (formato inesperado) no fim.
CREATE INDEX entregas_criado_em_idx     ON entregas (criado_em DESC NULLS LAST, codigo_rastreio);
CREATE INDEX entregas_atualizado_em_idx ON entregas (atualizado_em DESC NULLS LAST, codigo_rastreio);
CREATE INDEX entregas_status_idx        ON entregas (status, criado_em DESC NULLS LAST, codigo_rastreio);
CREATE INDEX entregas_historico_pendente_idx ON entregas (atualizado_em DESC NULLS LAST) WHERE historico_pendente;
-- Quase tempo real: a interface pergunta "o que foi gravado desde X".
CREATE INDEX entregas_sincronizado_em_idx ON entregas (sincronizado_em DESC);
-- Busca (código, nota fiscal, pedido, destinatário) por ILIKE: sem índice de propósito.
-- Com ~3 mil linhas a varredura é instantânea; pg_trgm seria complexidade sem ganho.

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
-- só eleva a prioridade (menor número = mais urgente) e incrementa a versão.
--   0 = pedido pela interface (sob demanda)
--   1 = mudança vista pelo incremental
--   2 = entrega não final (carga inicial)
--   3 = entrega final (carga inicial)
--   4 = divergência da reconciliação
-- "ordem" desempata dentro da prioridade (ex.: -epoch(criado_em) = mais recentes primeiro).
-- Ao concluir, o coletor apaga só se a versão não mudou (um pedido novo que chegou durante
-- a busca não se perde). Tentativas esgotadas ficam visíveis como estado 'esgotada'.
-- Reabertura: um pedido novo para um item 'esgotada' (a entrega mudou de novo, ou a interface
-- pediu) volta-o a 'pendente' com tentativas = 0, proxima_tentativa_em = now() e versao + 1.
-- ---------------------------------------------------------------------------
CREATE TABLE fila_detalhes (
  codigo_rastreio      text PRIMARY KEY,
  prioridade           smallint NOT NULL CHECK (prioridade BETWEEN 0 AND 4),
  ordem                double precision NOT NULL DEFAULT 0,
  motivo               text NOT NULL,
  estado               text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'esgotada')),
  versao               bigint NOT NULL DEFAULT 1 CHECK (versao >= 1),
  solicitado_em        timestamptz NOT NULL DEFAULT now(),
  tentativas           integer NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
  proxima_tentativa_em timestamptz NOT NULL DEFAULT now(),
  ultimo_erro          text
);

CREATE INDEX fila_detalhes_proxima_idx ON fila_detalhes (prioridade, ordem, proxima_tentativa_em)
  WHERE estado = 'pendente';

-- ---------------------------------------------------------------------------
-- Sessão com o portal (linha única). Persistida para que reinícios não gastem login;
-- o cookie é regravado a cada renovação, porque o portal invalida o anterior.
-- login_bloqueado_ate guarda o backoff de limite_excedido entre reinícios.
-- Nunca deve aparecer em log nem ser exposta pela API.
-- ---------------------------------------------------------------------------
CREATE TABLE sessao_portal (
  id                   smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cookie_rt            text,
  cookie_expira_em     timestamptz,
  access_token         text,
  expira_em            timestamptz,
  login_bloqueado_ate  timestamptz,
  logins_total         integer NOT NULL DEFAULT 0 CHECK (logins_total >= 0),
  ultimo_login_em      timestamptz,
  atualizado_em        timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sessao_portal (id) VALUES (1);

-- ---------------------------------------------------------------------------
-- Estado do coletor (linha única): identidade do portal, modo, checkpoints e contadores.
-- Lido pela página "Sincronização"; permite retomar a fase A, a varredura e o incremental.
-- ---------------------------------------------------------------------------
CREATE TABLE estado_coletor (
  id                       smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),

  -- Identidade: gravada na primeira execução. Se o coletor subir apontando para outro
  -- portal (ex.: real × falso) ou outro login, ele se recusa a misturar as bases.
  portal_url               text,
  portal_login             text,

  modo                     text NOT NULL DEFAULT 'iniciando'
                           CHECK (modo IN ('iniciando', 'carga', 'operando', 'espera', 'parado')),
  motivo_modo              text,                -- ex.: "conta encerrada em ...", "ambiente em preparação"

  -- Fase A (carga inicial por -criado_em). Offset, não página: o portal recorta por_pagina.
  fase_a_concluida         boolean NOT NULL DEFAULT false,
  fase_a_offset            integer NOT NULL DEFAULT 0 CHECK (fase_a_offset >= 0),
  fase_a_total_inicial     integer CHECK (fase_a_total_inicial >= 0),
  fase_a_iniciada_em       timestamptz,         -- relógio do portal (cabeçalho Date)
  fase_a_complementar      boolean NOT NULL DEFAULT false, -- passada extra após autoverificação

  -- Incremental (-atualizado_em até marca − margem)
  marca_incremental        timestamptz,         -- maior atualizado_em visto, limitado ao relógio do portal
  ultimo_ciclo_em          timestamptz,

  -- Varredura: leitura da lista completa por -criado_em. A fase A também é uma varredura
  -- (recebe um varredura_id ao começar). Cada entrega lida grava visto_varredura = id; a
  -- autoverificação compara count(*) WHERE visto_varredura = id com o total do portal.
  varredura_id             bigint NOT NULL DEFAULT 0 CHECK (varredura_id >= 0),
  varredura_offset         integer CHECK (varredura_offset >= 0),
  varredura_iniciada_em    timestamptz,
  varredura_teve_erro      boolean NOT NULL DEFAULT false,
  ultima_reconciliacao_em  timestamptz,         -- fim da última varredura completa sem erro

  conta_estado             jsonb,               -- última resposta de /conta/estado (sem envio_link)
  painel_por_status        jsonb,               -- só a contagem por status, para auditoria (I10)
  -- Ciclos seguidos em que a contagem local por status divergiu do painel; alerta a partir de 2.
  contagem_divergente_ciclos integer NOT NULL DEFAULT 0 CHECK (contagem_divergente_ciclos >= 0),
  contadores               jsonb NOT NULL DEFAULT '{}', -- requisicoes, logins, renovacoes, erros_429, erros_5xx...
  atualizado_em            timestamptz NOT NULL DEFAULT now()
);

INSERT INTO estado_coletor (id) VALUES (1);

-- ---------------------------------------------------------------------------
-- Atividade da interface (linha única). Escrita SÓ pela API, no máximo a cada ~5 s, quando
-- alguém tem a interface aberta; lida pelo coletor para escolher o ritmo do incremental
-- (~10 s com a interface ativa, ~30 s em repouso). Tabela própria para o estado do coletor
-- continuar com um único escritor. Não guarda nada sensível.
-- ---------------------------------------------------------------------------
CREATE TABLE atividade_interface (
  id         smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  ativa_em   timestamptz
);

INSERT INTO atividade_interface (id) VALUES (1);

-- ---------------------------------------------------------------------------
-- Saúde por rota do portal (feedback gradual; ver grafo de dependência em docs/modelo/rotas.md).
-- ---------------------------------------------------------------------------
CREATE TABLE saude_rotas (
  rota                 text PRIMARY KEY
                       CHECK (rota IN ('login', 'renovar', 'conta', 'lista', 'detalhe', 'painel')),
  estado               text NOT NULL DEFAULT 'desconhecido'
                       CHECK (estado IN ('ok', 'lenta', 'limitada', 'falhando', 'desconhecido')),
  desde                timestamptz NOT NULL DEFAULT now(),
  ultimo_sucesso_em    timestamptz,
  ultima_falha_em      timestamptz,
  falhas_consecutivas  integer NOT NULL DEFAULT 0 CHECK (falhas_consecutivas >= 0),
  ultimo_erro          text,
  latencia_ms          integer CHECK (latencia_ms >= 0)
);

INSERT INTO saude_rotas (rota) VALUES ('login'), ('renovar'), ('conta'), ('lista'), ('detalhe'), ('painel');

-- ---------------------------------------------------------------------------
-- Alertas: problemas de fidelidade da cópia, pelas invariantes de sincronização (regressão de
-- atualizado_em, histórico encolhido ou truncado, formato inesperado, divergência de contagem...).
-- Regras de negócio (transição de status estranha, valor negativo) não geram alerta aqui:
-- são da camada de domínio (docs/modelo/invariantes.md).
-- Deduplicados por chave enquanto abertos: a recorrência só incrementa a contagem.
-- Não é log: só o que a interface precisa mostrar ao usuário.
-- ---------------------------------------------------------------------------
CREATE TABLE alertas (
  id               bigserial PRIMARY KEY,
  chave            text NOT NULL,          -- ex.: 'contagem_divergente', 'regressao:RC123'
  tipo             text NOT NULL,
  codigo_rastreio  text,
  detalhes         jsonb NOT NULL DEFAULT '{}',
  contagem         integer NOT NULL DEFAULT 1 CHECK (contagem >= 1),
  primeiro_em      timestamptz NOT NULL DEFAULT now(),
  ultimo_em        timestamptz NOT NULL DEFAULT now(),
  resolvido_em     timestamptz
);

CREATE UNIQUE INDEX alertas_abertos_chave_idx ON alertas (chave) WHERE resolvido_em IS NULL;
CREATE INDEX alertas_recentes_idx ON alertas (ultimo_em DESC);
-- Tela de detalhe: alertas de uma entrega.
CREATE INDEX alertas_codigo_idx ON alertas (codigo_rastreio) WHERE codigo_rastreio IS NOT NULL;
