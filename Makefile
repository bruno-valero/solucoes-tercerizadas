.DEFAULT_GOAL := ajuda
.PHONY: ajuda env credenciais local dev zerar do-zero logs parar testar falso falso-parar

COMPOSE := docker compose
# O portal falso roda em projeto e volume separados, com portas próprias no host,
# para a base do portal real nunca se misturar com a do falso. docker-compose.falso.yml
# acrescenta o serviço do falso e troca destino e credenciais do coletor (demo/demo123).
COMPOSE_FALSO := PORTA_API=$${PORTA_API_FALSO:-3001} PORTA_DB_HOST=$${PORTA_DB_FALSO:-5545} \
	docker compose -p rotacerta-falso -f docker-compose.yml -f docker-compose.falso.yml

# Lê do .env só as variáveis sem segredo que a API e o migrador precisam no host (make dev).
# As credenciais ficam só com o coletor, que carrega o .env sozinho.
VARS_DEV = set -a; eval "$$(grep -E '^(DATABASE_URL|PORTA_API)=' .env)"; set +a

ajuda: ## Lista os alvos
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-12s %s\n", $$1, $$2}'

# Cria o .env só se não existir; nunca sobrescreve um existente.
env:
	@if [ ! -f .env ]; then \
		cp .env.example .env; \
		echo ">> .env criado a partir de .env.example. Preencha RC_LOGIN e RC_SENHA."; \
	fi

# Falha rápido, antes de qualquer requisição, se as credenciais do portal real faltarem.
# Vazio, só aspas ('' ou "") ou só espaços contam como faltando: um login com credencial
# vazia gastaria o limite de login do portal. O coletor repete a checagem ao iniciar.
credenciais: env
	@for v in RC_LOGIN RC_SENHA; do \
		valor=$$(grep -E "^$$v=" .env | tail -n 1 | cut -d= -f2- \
			| sed -E "s/^[[:space:]]+//; s/[[:space:]]+$$//; s/^['\"]//; s/['\"]$$//; s/^[[:space:]]+//; s/[[:space:]]+$$//"); \
		[ -n "$$valor" ] || { echo ">> Preencha $$v no .env antes de subir contra o portal real."; exit 1; }; \
	done

local: credenciais ## Sobe tudo no Docker (banco, migração, API, coletor) e mostra os logs
	$(COMPOSE) up -d --build --wait
	@porta=$$(grep -E '^PORTA_API=' .env | cut -d= -f2); echo ">> Interface e API em http://localhost:$${porta:-3000}"
	$(COMPOSE) logs -f coletor

dev: credenciais ## Só o Postgres no Docker; API, coletor e web no host com recarga
	-$(COMPOSE) stop coletor api
	$(COMPOSE) up -d --wait db
	pnpm install
	$(VARS_DEV); pnpm migrar && pnpm dev

zerar: ## Apaga a base e a sessão salva do portal real (o próximo início gasta um login)
	$(COMPOSE) down -v

do-zero: credenciais zerar ## zerar + build sem cache + local (ensaio cronometrado)
	$(COMPOSE) build --no-cache
	$(MAKE) local

logs: ## Logs do coletor
	$(COMPOSE) logs -f coletor

parar: ## Para os serviços mantendo os dados
	$(COMPOSE) down

testar: ## Typecheck, validação das amostras e testes
	pnpm typecheck
	pnpm verificar-amostras
	node --test "apps/*/test/**/*.test.ts" "packages/*/test/**/*.test.ts"

# Sempre do zero: o falso guarda as entregas só na memória e as regenera ao reiniciar;
# uma base que sobrevivesse a ele ficaria com dados que o falso não tem mais.
falso: env ## Contingência: sobe tudo do zero contra o portal falso (projeto e base separados)
	$(COMPOSE_FALSO) down -v --remove-orphans
	$(COMPOSE_FALSO) up -d --build --wait
	@echo ">> Rodando contra o PORTAL FALSO (não o real)."
	@echo ">> Interface em http://localhost:$${PORTA_API_FALSO:-3001} · portal falso e /_controle em http://localhost:$${PORTA_FALSO_HOST:-4010}"
	$(COMPOSE_FALSO) logs -f coletor

falso-parar: ## Para a contingência e apaga a base dela (o falso não guarda estado)
	$(COMPOSE_FALSO) down -v --remove-orphans
