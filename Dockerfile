# Single-image deploy: Express serves the commerce API, /mcp and the built Genie app.
FROM node:20-slim AS build

# Prisma's query engine needs OpenSSL on slim images.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first, so a source-only change does not reinstall the world.
COPY server/package*.json ./server/
COPY web/package*.json ./web/
RUN npm --prefix server ci && npm --prefix web ci

COPY . .

# Postgres in production; the committed default is SQLite for local development.
ARG DB_PROVIDER=postgres
RUN npm --prefix server run db:${DB_PROVIDER} \
    && npm --prefix server run db:generate \
    && npm --prefix web run build \
    && npm --prefix server run build

# ---------------------------------------------------------------- runtime --
FROM node:20-slim

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/server/package*.json ./server/
COPY --from=build /app/server/node_modules ./server/node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/prisma ./server/prisma
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/data ./data

EXPOSE 8787

# `prisma db push` on boot keeps a fresh database in step. Seeding is its own step: it writes only
# when the dataset has changed, never deletes, and a failure does not stop an already loaded app.
WORKDIR /app/server
CMD ["sh", "-c", "npx prisma db push --skip-generate --accept-data-loss && node dist/seed.js && node dist/index.js"]
