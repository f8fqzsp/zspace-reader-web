# ---------- 构建阶段 ----------
FROM node:22-alpine AS builder

WORKDIR /app

ARG NPM_REGISTRY=""

# 先复制依赖清单，充分利用 Docker 层缓存
COPY package.json package-lock.json ./
RUN if [ -n "$NPM_REGISTRY" ]; then \
      reg="${NPM_REGISTRY%/}"; \
      sed -i "s|https://registry.npmjs.org|${reg}|g" package-lock.json; \
      npm config set registry "${reg}/"; \
    fi && npm ci --no-audit --no-fund

# 复制源码并构建前端与 Node 服务端
COPY . .
RUN npm run build

# ---------- 运行阶段 ----------
FROM node:22-alpine AS runtime

LABEL org.opencontainers.image.title="ZSpace Reader Web" \
      org.opencontainers.image.description="Zero-invasion PC Web reader for ZSpace NAS official zreader backend" \
      org.opencontainers.image.licenses="LicenseRef-MITNC-1.0"

ENV NODE_ENV=production \
    PORT=3080 \
    ZSPACE_URL="" \
    LOCK_ZSPACE_URL="false"

WORKDIR /app

ARG NPM_REGISTRY=""

COPY package.json package-lock.json ./
RUN if [ -n "$NPM_REGISTRY" ]; then \
      reg="${NPM_REGISTRY%/}"; \
      sed -i "s|https://registry.npmjs.org|${reg}|g" package-lock.json; \
      npm config set registry "${reg}/"; \
    fi && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# 仅复制构建产物：前端静态资源与编译后的服务端
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/dist-server ./dist-server
RUN chown -R node:node /app

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3080) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

EXPOSE 3080

CMD ["node", "dist-server/server/index.js"]
