# Uma única imagem da aplicação. O comando de cada serviço (migrar, api,
# coletor, portal-falso) é definido no docker-compose.yml.
FROM node:24-slim AS base
RUN corepack enable
WORKDIR /app

# Estágio 1: build estático da interface (precisa das devDependencies do Vite).
FROM base AS web
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
RUN pnpm --filter @rotacerta/web build

# Estágio 2: runtime só com dependências de produção + dist da web.
# Node 24 executa os .ts diretamente, então não há etapa de compilação.
FROM base AS runtime
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod
COPY --from=web /app/apps/web/dist apps/web/dist
ENV NODE_ENV=production
USER node
CMD ["node", "apps/api/src/principal.ts"]
