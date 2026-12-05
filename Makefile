.DEFAULT_GOAL := ajuda
.PHONY: ajuda env credenciais local dev zerar do-zero logs parar testar falso falso-parar falso-zerar

COMPOSE := docker compose
# O portal falso roda em projeto e volume separados, com portas próprias no host,
# para a base do portal real nunca se misturar com a do falso.
COMPOSE_FALSO := PORTAL_URL=http://portal-falso:4010 RC_LOGIN=demo RC_SENHA=demo123 \
	PORTA_API=$${PORTA_API_FALSO:-3001} PORTA_DB_HOST=$${PORTA_DB_FALSO:-5545} \
	docker compose -p rotacerta-falso --profile falso

ajuda: ## Lista os alvos
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-12s %s\n", $$1, $$2}'

# Cria o .env só se não existir; nunca sobrescreve um existente.
env:
	@if [ ! -f .env ]; then \
		cp .env.example .env; \
		echo ">> .env criado a partir de .env.example. Preencha RC_LOGIN e RC_SENHA."; \
	fi

# Falha rápido, antes de qualquer requisição, se as credenciais do portal real faltarem.
credenciais: env
	@grep -Eq '^RC_LOGIN=.+' .env && grep -Eq '^RC_SENHA=.+' .env || \
		{ echo ">> Preencha RC_LOGIN e RC_SENHA no .env antes de subir contra o portal real."; exit 1; }

local: credenciais ## Sobe tudo no Docker (banco, migração, API, coletor) e mostra os logs
	$(COMPOSE) up -d --build --wait
	@echo ">> Interface e API em http://localhost:$$(grep -E '^PORTA_API=' .env | cut -d= -f2 || echo 3000)"
	$(COMPOSE) logs -f coletor

dev: env ## Só o Postgres no Docker; API, coletor e web no host com recarga
	-$(COMPOSE) stop coletor api
	$(COMPOSE) up -d --wait db
	pnpm install
	pnpm migrar
	pnpm dev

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

falso: env ## Contingência: sobe tudo contra o portal falso (projeto e base separados)
	$(COMPOSE_FALSO) up -d --build --wait
	@echo ">> Rodando contra o PORTAL FALSO (não o real)."
	@echo ">> Interface em http://localhost:$${PORTA_API_FALSO:-3001} · portal falso e /_controle em http://localhost:$${PORTA_FALSO_HOST:-4010}"
	$(COMPOSE_FALSO) logs -f coletor

falso-parar: ## Para a contingência mantendo os dados dela
	$(COMPOSE_FALSO) down

falso-zerar: ## Apaga a base da contingência
	$(COMPOSE_FALSO) down -v
