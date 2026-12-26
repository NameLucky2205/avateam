# AGENTS.md — AVATEAM Community Edition Guide for AI Coding Agents

This file gives coding agents (Claude Code, Codex, Cursor, Antigravity) the exact map, invariants, and verification commands for **AVATEAM Community Edition (Apache-2.0)**.

## Repository Map

- `apps/api/` — Express + TypeScript ESM backend (`src/`), PostgreSQL `pg`, JSON-RPC 2.0 MCP server (`src/mcp/`), edition plugin contract (`src/edition/`).
- `apps/web/` — Vue 3 + Vite 6 + Tailwind CSS v4 frontend (`src/`), Reka UI primitives (`src/components/ui/`), V5-B icons (`src/components/icons/`).
- `packages/shared/` — Pure TypeScript domain models, schemas, formulas, and Open-Core capability catalog (`src/editions.ts`).
- `packages/design-kit/` — Standalone V5-B Design System tokens, SVG icons, and Vue/Web Components primitives.
- `packages/db/` — PostgreSQL 16 baseline migration (`migrations/0001_baseline.sql`), migrator, base seed (`seed.mjs`), and synthetic demo seed (`seed-demo.mjs`).
- `deploy-oss/` — Hardened Docker Compose (`docker-compose.yml`), 60-second Demo Compose (`docker-compose.demo.yml`), non-root Nginx (`nginx.conf`), and interactive bootstrap (`setup.sh`).

## Architecture Invariants

1. **PostgreSQL Row-Level Security (RLS):** All runtime HTTP requests run inside `runWithAccount(accountId, ...)` using the restricted `APP_DATABASE_URL` (`NOBYPASSRLS`) role. Never use `bypassQuery` or `bypassConnect` in business logic — enforced by ESLint.
2. **Open-Core CE/EE Boundary:** Never import from `**/ee/**` inside `apps/{api,web}/src/`. All edition checks go through `src/edition/` (`EditionPlugin` on API, `hasCapability` / `<CapabilityGate>` on Web).
3. **Design System Consistency:** Import UI icons exclusively from `@/components/icons` (direct `lucide-vue-next` imports are blocked by ESLint).
4. **Zero Secrets & Synthetic Fixtures Only:** All tests must use `@example.com`, RFC 5737 IPs, and synthetic tax/bank IDs. Construct synthetic token strings via `.join(...)` so secret scanners never false-positive.

## Exact Commands

```bash
# 60-second demo test-drive (localhost:8080, admin / demo-admin-password)
docker compose -f deploy-oss/docker-compose.demo.yml up -d --build

# Local development (PostgreSQL 16 + migrate + seed + API :4000 + Web :5173)
cp .env.example .env && pnpm install && pnpm dev

# Mandatory verification before PR
pnpm --filter @avateam/design-kit build
pnpm -r typecheck
pnpm lint
pnpm --filter @avateam/shared test
pnpm --filter @avateam/design-kit test
pnpm --filter @avateam/web test
pnpm --filter @avateam/api test
pnpm mcp:docs:check
```

## Security & PR Expectations

- `NODE_ENV=production` fails closed on missing `APP_ENCRYPTION_KEY`, `APP_DATABASE_URL`, `INBOUND_WEBHOOK_SECRET`, or default `ADMIN_PASSWORD`.
- Keep functions small, prefer immutable updates, and attach regression tests to every bug fix. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
