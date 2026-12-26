# CLAUDE.md — AVATEAM (Team ERP) Community Edition

Guidance for Claude Code and contributors working in this repository. Tool-agnostic rules are mirrored in [AGENTS.md](AGENTS.md).

## Stack & Monorepo

- **Runtime:** Node.js 24 LTS (`>=22.23.5`), pnpm `10.33.2`, TypeScript `5.9` (ESM).
- **Workspaces (`pnpm-workspace.yaml`):**
  - `apps/api` (`@avateam/api`) — Express 4 HTTP API (~52 CE routers), background worker (`src/worker-entry.ts`), MCP JSON-RPC 2.0 server (`src/mcp/`, 85 tools), PostgreSQL 16.
  - `apps/web` (`@avateam/web`) — Vue 3.5, Vite 6, Tailwind CSS v4, Reka UI, Tiptap 3, UI-Kit v2.3.0 (`src/components/ui/`), F1 Help (`help/`).
  - `packages/shared` (`@avateam/shared`) — shared TS contracts (25 field types, formulas, timezones, workflow models).
  - `packages/db` (`@avateam/db`) — SQL migrations (`migrations/`), seeders, test DB template helper (`setup-test-db.mjs`).
  - `packages/design-kit` (`@avateam/design-kit`) — V5-B tokens, 257 three-layer SVG icons, Vue & Web Components (`./elements`), `UI_KIT_MANIFEST`, CLI.

## Commands (Verified)

```bash
# Bootstrap local PostgreSQL 16 (UTF-8 on 127.0.0.1:5544) + migrate + seed + build design-kit + dev
pnpm dev

# Manual DB setup & isolated test database (`avateam_test`)
pnpm db:up && node packages/db/wait.mjs
pnpm db:migrate && pnpm db:seed && pnpm db:teams
pnpm --filter @avateam/api test:setup

# Required build before web typecheck / CLI
pnpm --filter @avateam/design-kit build

# Full verification (note: web uses vue-tsc via `pnpm -r typecheck`)
pnpm -r typecheck
pnpm lint
pnpm --filter @avateam/shared test
pnpm --filter @avateam/design-kit test
pnpm --filter @avateam/web test
pnpm --filter @avateam/api test

# Production builds (pure Node ESM for API, static SPA for Web)
pnpm --filter @avateam/api build
pnpm --filter @avateam/web build

# Regenerate & check MCP tool reference (`docs/mcp-tools.md`)
pnpm mcp:docs && pnpm mcp:docs:check
```

## How to Verify Changes

A green build is not enough — verify runtime behavior:
1. Run `pnpm --filter @avateam/design-kit build`, `pnpm -r typecheck`, and `pnpm lint`.
2. Run affected Vitest suites (`shared`, `design-kit`, `web`, `api`). If you changed SQL migrations, re-run `pnpm --filter @avateam/api test:setup` first.
3. For API/UI work, verify `GET http://localhost:4000/api/health` and inspect the live Vue screen in a browser (`http://localhost:5173`).

## Non-Negotiable Invariants

- **PostgreSQL RLS:** Business queries MUST use `pool` (`avateam_app`, `NOBYPASSRLS`) inside `runWithAccount(accountId, fn)`. Never use the owner `bypassPool` for tenant data.
- **SQL & Validation:** Always use parameterized SQL (`$1`, `$2`). Validate external inputs with `Zod` and bounded array limits (`apps/api/src/security/bounded-array.ts`).
- **SSRF & Secrets:** Use `safeOutboundFetch` / `assertPublicHost` (`apps/api/src/security/outbound-http.ts`) for user-provided URLs/hosts. Encrypt stored secrets via `encryptSecret` (`apps/api/src/security/crypto.ts`). Never commit `.env` or secrets.
- **Filter DSL:** Record lists, Kanban, Gantt, Calendar, and smart task folders MUST query `POST /api/records/search` and `POST /api/records/counts` — do not add client-side filtering over truncated lists.
- **UI-Kit-First:** Use the 23 registered primitives in `apps/web/src/components/ui/` and `GlassIcon` from `@avateam/design-kit`. Inspect catalog with `npx avateam-design-kit components`. Never add raw styled `<button>` elements or hardcoded colors that break Light/Dark/High-Contrast themes.

## Known Pitfalls

- `packages/design-kit` must be built (`pnpm --filter @avateam/design-kit build`) before running `pnpm -r typecheck` or `npx avateam-design-kit components`.
- `vue-tsc` can need extra V8 heap on large diffs: `NODE_OPTIONS=--max-old-space-size=6144 pnpm -r typecheck`.
- PostgreSQL **must** be initialized with `UTF8` encoding; `avateam_test` must have `ALTER DATABASE avateam_test SET app.current_account = '1'` (handled automatically by `test:setup`).
- In `NODE_ENV=production`, `DATABASE_URL`, `APP_DATABASE_URL`, and `APP_ENCRYPTION_KEY` are fail-closed mandatory.
