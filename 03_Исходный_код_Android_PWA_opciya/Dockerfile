# Образ «Опции» для одного узла (ADR-001).
#
# Сборка:   docker build -t opciya:latest .
# Запуск:   см. deploy/docker-compose.yml (api + Caddy).
#
# Почему две стадии: чтобы в рантайм-образ не попали dev-зависимости Vite/Tailwind
# и исходники сборки. Сервер исполняется через tsx (он в dependencies, не в dev),
# поэтому компиляция в JS на этапе сборки не требуется.

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    SERVE_STATIC=1 \
    API_HOST=0.0.0.0 \
    API_PORT=3001 \
    DATA_DIR=/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY server ./server
COPY src ./src
COPY public ./public
# deploy/backup.mjs нужен сервису `backup` из docker-compose (см. deploy/README.md)
COPY deploy ./deploy

# Каталог данных доступен непривилегированному пользователю runtime.
RUN mkdir -p /data && chown node:node /data

# Контейнер приложения не должен работать от root.
USER node

# Данные (SQLite) живут в томе: образ можно пересобирать без потери истории.
# Compose публикует API только на loopback хоста для локальной диагностики.
VOLUME ["/data"]
EXPOSE 3001

# Запуск без npx/sh: SIGTERM должен приходить прямо в процесс (graceful shutdown)
CMD ["node_modules/.bin/tsx", "server/index.ts"]
