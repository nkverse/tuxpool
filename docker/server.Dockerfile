# syntax=docker/dockerfile:1

# Build the Cockpit static assets from source.
FROM node:22-bookworm-slim AS web-builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/protocol ./packages/protocol
COPY web/package.json web/package-lock.json ./web/
RUN npm ci --ignore-scripts && npm --prefix web ci --ignore-scripts
COPY web ./web
RUN npm --prefix web run build

# Self-hosted Pool server with the built Cockpit and SQLite on /data.
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    TUXPOOL_BIND_HOST=127.0.0.1 \
    TUXPOOL_BIND_PORT=8787 \
    TUXPOOL_DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY packages/protocol ./packages/protocol
COPY packages/lease-client ./packages/lease-client
COPY src ./src
COPY --from=web-builder /app/web/dist ./web/dist
VOLUME ["/data"]
EXPOSE 8787
CMD ["node", "--import", "tsx", "src/node/main.ts"]
