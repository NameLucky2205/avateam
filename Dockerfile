# syntax=docker/dockerfile:1.7

# Multi-stage production Dockerfile for AVATEAM (Team ERP).
# Targets:
#   - api: runs `node apps/api/dist/server.js` (also supports `AVATEAM_PROCESS_ROLE=worker`
#          and one-shot DB scripts such as `node packages/db/migrate.mjs`).
#   - web: Nginx serving the built SPA and proxying `/api/` to the API service.

ARG NODE_IMAGE=node:24.22.3-bookworm-slim
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.27-alpine

# ── Base Node + pnpm ─────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS base
WORKDIR /app

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@10.33.2 --activate

# ── Full dependencies + workspace build ──────────────────────────────────────
FROM base AS builder

ARG AVATEAM_EDITION=community
ENV AVATEAM_EDITION=${AVATEAM_EDITION}

# Copy workspace manifests & lockfile first for layer caching.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY patches ./patches
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/design-kit/package.json ./packages/design-kit/package.json
COPY packages/shared/package.json ./packages/shared/package.json

RUN pnpm install --frozen-lockfile

# Copy workspace sources and build-time assets.
COPY packages/design-kit ./packages/design-kit
COPY packages/shared ./packages/shared
COPY packages/db ./packages/db
COPY apps/api ./apps/api
COPY apps/web ./apps/web
COPY help ./help
COPY changes ./changes

# Ensure optional runtime asset directories exist even in minimal CE builds,
# and strip any EE overlays before compilation in community edition.
RUN mkdir -p changes apps/web/public/mail-brands && \
    if [ "$AVATEAM_EDITION" = "community" ]; then \
      rm -rf apps/api/ee apps/web/ee; \
    fi

RUN pnpm --filter @avateam/design-kit build \
 && pnpm --filter @avateam/shared build \
 && pnpm --filter @avateam/api build

ARG AVATEAM_DEFAULT_LOCALE=
ENV AVATEAM_DEFAULT_LOCALE=${AVATEAM_DEFAULT_LOCALE}
RUN VITE_DEFAULT_LOCALE="${AVATEAM_DEFAULT_LOCALE:-$( [ "$AVATEAM_EDITION" = "community" ] && echo en || echo ru )}" \
    pnpm --filter @avateam/web build

# ── Production-only dependencies for API, worker, and DB scripts ─────────────
FROM base AS prod-deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/design-kit/package.json ./packages/design-kit/package.json
COPY packages/shared/package.json ./packages/shared/package.json

RUN pnpm install --frozen-lockfile --prod \
      --filter @avateam/api... \
      --filter @avateam/db...

# ── API / Worker / Migrate runtime target ────────────────────────────────────
FROM ${NODE_IMAGE} AS api
WORKDIR /app

ARG AVATEAM_EDITION=community
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=4000 \
    FILES_DIR=/data/files \
    AVATEAM_EDITION=${AVATEAM_EDITION}

RUN mkdir -p /data/files && chown -R node:node /data/files

COPY --chown=node:node package.json ./package.json
COPY --chown=node:node apps/api/package.json ./apps/api/package.json
COPY --chown=node:node packages/shared/package.json ./packages/shared/package.json

# Production node_modules (pnpm virtual store + workspace package links).
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=prod-deps --chown=node:node /app/packages/db/node_modules ./packages/db/node_modules

# Compiled API output (includes bundled _shared and CA certs).
COPY --from=builder --chown=node:node /app/apps/api/dist ./apps/api/dist

# Runtime assets read by API (`changes/`, `help/`, contract templates, mail brand logos).
COPY --from=builder --chown=node:node /app/changes ./changes
COPY --from=builder --chown=node:node /app/help ./help
COPY --from=builder --chown=node:node /app/apps/api/templates ./apps/api/templates
COPY --from=builder --chown=node:node /app/apps/web/public/mail-brands ./apps/web/public/mail-brands

# DB migration and seed scripts (excluding local legacy data via .dockerignore).
COPY --from=builder --chown=node:node /app/packages/db ./packages/db

COPY --chmod=0755 deploy-oss/docker-entrypoint.sh /usr/local/bin/avateam-entrypoint.sh

USER node
EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.API_PORT || 4000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/local/bin/avateam-entrypoint.sh"]
CMD ["node", "apps/api/dist/server.js"]

# ── Web (non-root Nginx SPA + API reverse proxy) runtime target ──────────────
FROM ${NGINX_IMAGE} AS web

COPY deploy-oss/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["wget", "-qO-", "http://127.0.0.1:8080/healthz"]
