.DEFAULT_GOAL := ajuda
.PHONY: ajuda env local dev zerar do-zero logs parar testar falso

COMPOSE := docker compose

ajuda: ## Lista os alvos
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-10s %s\n", $$1, $$2}'

# Cria o .env só se não existir; nunca sobrescreve um existente.
env:
	@if [ ! -f .env ]; then \
		cp .env.example .env; \
		echo ">> .env criado a partir de .env.example. Preencha RC_LOGIN e RC_SENHA."; \
	fi

local: env ## Sobe tudo no Docker (banco, migração, API, coletor) e mostra os logs
	$(COMPOSE) up -d --build --wait
	@echo ">> Interface e API em http://localhost:$${PORTA_API:-3000}"
	$(COMPOSE) logs -f coletor

dev: env ## So o Postgres no Docker; API, coletor e web no host com recarga
	$(COMPOSE) up -d --wait db
	pnpm install
	pnpm migrar
	pnpm dev

zerar: ## Apaga a base e a sessao salva (volume do Postgres)
	$(COMPOSE) --profile falso down -v

do-zero: env zerar ## zerar + build sem cache + local (ensaio cronometrado)
	$(COMPOSE) build --no-cache
	$(MAKE) local

logs: ## Logs do coletor
	$(COMPOSE) logs -f coletor

parar: ## Para os servicos mantendo os dados
	$(COMPOSE) --profile falso down

testar: ## Typecheck, validacao das amostras e testes
	pnpm typecheck
	pnpm verificar-amostras
	node --test

falso: env ## Sobe contra o portal falso (contingencia da demo)
	PORTAL_URL=http://portal-falso:4010 $(COMPOSE) --profile falso up -d --build --wait
	@echo ">> Rodando contra o portal falso, nao contra o portal real."
	PORTAL_URL=http://portal-falso:4010 $(COMPOSE) --profile falso logs -f coletor
