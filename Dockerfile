# CampusPulse MCP server: Streamable HTTP transport for remote deployment.
# Build:  docker build -t campuspulse-mcp .
# Run:    docker run -p 3001:3001 -e ALLOWED_HOSTS=localhost,127.0.0.1 -v campuspulse-data:/app/data campuspulse-mcp
# Health: GET /healthz     MCP endpoint: POST /mcp (Authorization: Bearer <api key>)

# ---- build stage: install everything, bundle the ui:// views ----
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY ui ./ui
COPY scripts ./scripts
COPY server ./server
RUN npx tsx scripts/build-ui.ts && npm prune --omit=dev

# ---- runtime stage: production deps + server source + built views ----
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    HTTP_HOST=0.0.0.0 \
    HTTP_PORT=3001 \
    DATABASE_PATH=/app/data/campuspulse.db
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/ui/dist ./ui/dist
COPY package.json tsconfig.json ./
COPY server ./server
COPY scripts/seed.ts scripts/docker-entrypoint.sh ./scripts/
RUN mkdir -p /app/data && chown -R node:node /app/data && chmod +x scripts/docker-entrypoint.sh
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.HTTP_PORT||3001)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["./scripts/docker-entrypoint.sh"]
