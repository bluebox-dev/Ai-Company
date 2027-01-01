# Control plane: gateway, admin console, orchestrator, LLM proxy, egress proxy.
FROM node:24-bookworm-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:24-bookworm-slim AS server
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=server /app/server/node_modules /app/server/node_modules
COPY server/package.json /app/server/
COPY server/src /app/server/src
COPY server/presets /app/server/presets
COPY server/seccomp /app/server/seccomp
COPY server/seed /app/server/seed
COPY --from=web /app/web/dist /app/web/dist
# Runs as root inside the container because it drives the Docker socket (root-equivalent on the host).
EXPOSE 8080 8081 8090 3128
CMD ["node", "/app/server/src/main.ts"]
