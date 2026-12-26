# Architecture

AVATEAM (Team ERP) is a TypeScript pnpm monorepo built around a **PostgreSQL 16 JSONB metamodel**, **Row-Level Security (`avateam_app`)**, a **transactional outbox & workflow engine**, an **Express 4 modular API**, a **Vue 3.5 SPA**, and a **JSON-RPC 2.0 MCP server (85 tools)**.

---

## System Topology

```mermaid
flowchart TB
  subgraph Clients
    Web["Vue 3.5 SPA\n(apps/web + @avateam/design-kit)"]
    MCP["External AI Agents\n(Claude Code / Cursor / Codex)"]
    Hooks["Webhooks\n(GitLab / Telegram / Inbound)"]
  end

  Proxy["Reverse Proxy (Caddy / Nginx)\nTLS + Static SPA + /api proxy"]

  Web --> Proxy
  MCP -->|"POST /api/mcp"| Proxy
  Hooks -->|"/api/inbound/*"| Proxy

  subgraph Runtime["Node.js 24 LTS Runtime (apps/api)"]
    API["HTTP API Process\nAVATEAM_PROCESS_ROLE=api|combined\n~52 CE Express routers"]
    Worker["Background Worker Process\nAVATEAM_PROCESS_ROLE=worker|combined\nOutbox · Workflows · Mail · Retries"]
  end

  Proxy --> API
  API -->|"avateam_app (RLS enforced)"| PG[("PostgreSQL 16 (UTF-8)\nJSONB Metamodel + FTS + RLS")]
  API -->|"avateam (pre-auth lookup only)"| PG
  Worker -->|"runWithAccount(accountId)"| PG
  API --> Files[("SHA-256 File Store\nFILES_DIR")]
  Worker --> Files
```

---

## Monorepo Layout

The repository is organized as a pnpm (`10.33.2`) workspace (`pnpm-workspace.yaml`) with **5 core workspaces** plus optional companion packages:

| Path | Package | Responsibility |
| --- | --- | --- |
| `apps/api` | `@avateam/api` | Express 4 HTTP API (~52 CE routers), background worker (`worker-entry.ts`), MCP JSON-RPC server, workflows, mail, helpdesk, dev suite, AI assistant |
| `apps/web` | `@avateam/web` | Vue 3.5 + Vite 6 + Tailwind CSS v4 + Reka UI + Tiptap 3 SPA, UI-Kit v2.3.0 primitives, F1 Interactive Help Center |
| `packages/shared` | `@avateam/shared` | Cross-tier TypeScript contracts: 25 metamodel field types, composite schemas, formula helpers, timezone & money utilities, workflow models |
| `packages/db` | `@avateam/db` | SQL migration runner (`migrate.mjs`), idempotent seeders (`seed.mjs`, `seed-auth.mjs`, `seed-teams.mjs`), test DB bootstrap (`setup-test-db.mjs`) |
| `packages/design-kit` | `@avateam/design-kit` | V5-B optical CSS tokens, 257 three-layer vector SVG icons, Vue 3 components, Web Components (`./elements`), machine-readable `UI_KIT_MANIFEST`, CLI |
| `packages/bug-capture-widget` | `@avateam/bug-capture-widget` | Embeddable browser widget for external bug capture |
| `help/` | — | 14 Markdown help articles compiled into the in-app F1 Help Center |

---

## API & Background Worker Process Split

`apps/api` supports both single-process and horizontally separated deployments controlled by `AVATEAM_PROCESS_ROLE` (`apps/api/src/runtime/roles.ts`):

| Entrypoint | `AVATEAM_PROCESS_ROLE` | Behavior |
| --- | --- | --- |
| `dist/server.js` (`src/server.ts`) | `combined` *(default)* | Serves HTTP API and starts background worker once listening |
| `dist/server.js` (`src/server.ts`) | `api` | Serves HTTP API only (scale horizontally behind a load balancer) |
| `dist/worker-entry.js` (`src/worker-entry.ts`) | `worker` *(default)* | Runs background schedulers, outbox consumer, mail sync, and retries only |

Invalid role/entrypoint combinations fail closed on startup. Graceful shutdown (`apps/api/src/runtime/lifecycle.ts`) drains in-flight HTTP requests, stops schedulers, flushes logs, and closes PostgreSQL pools cleanly within `AVATEAM_SHUTDOWN_TIMEOUT_MS` (default `30000` ms).

Production builds (`pnpm --filter @avateam/api build`) compile TypeScript to pure Node ESM JavaScript (`apps/api/dist/`) with `@avateam/shared` bundled into `dist/_shared` so production containers run on plain Node without `tsx`.

---

## PostgreSQL 16 & Row-Level Security (RLS)

Multi-tenant data isolation is enforced inside PostgreSQL itself rather than relying solely on application `WHERE` clauses (`apps/api/src/db.ts`):

1. **Two connection pools:**
   - **Application pool (`APP_DATABASE_URL`):** connects as `avateam_app` (`NOSUPERUSER`, `NOBYPASSRLS`). Every business query uses this pool.
   - **Elevated pool (`DATABASE_URL`):** connects as the owner role (`avateam`) strictly for SQL migrations, seeding, and pre-authentication login lookup (before an account ID is known).
2. **Per-request `AsyncLocalStorage` context:**
   - Authenticated HTTP middleware, MCP authentication, and background worker jobs wrap execution in `runWithAccount(accountId, fn)`.
   - On every pool checkout, `db.ts` executes `set_config('app.current_account', $1, false)` for that checkout.
3. **Fail-closed guarantee:**
   - In production, executing a query through `pool` outside `runWithAccount` binds `app.current_account = '0'`, causing RLS policies to return **zero rows** rather than leaking another tenant's data.
   - Session JIT compilation is disabled (`-c jit=off`) to prevent latency spikes on recursive visibility queries.

---

## Metamodel & JSONB Record Engine

Instead of creating rigid tables for every business entity, AVATEAM models entities dynamically:

- **`object_types`:** defines classes of records (`task`, `deal`, `lead`, `contact`, `counterparty`, `contract`, `ticket`, `project`, or user-defined types), linked to status sets and role permissions.
- **`fields`:** **25 field types** defined in `packages/shared/src/field-types.ts`:
  - Text & Numeric: `string`, `text`, `number`, `money`, `phone`, `email`, `location`
  - Choice: `checkbox`, `list`, `multilist`
  - Date & Time: `date`, `datetime`, `period`
  - Relations & Files: `directory`, `contact`, `employee`, `task`, `project`, `file`
  - Computed: `calc` (formula-driven read-only fields)
  - Composite JSONB objects: `address`, `currency`, `phone_field`, `email_field`, `fullname`
- **`status_sets` & `statuses`:** workflow states with transition graphs and WIP limits.
- **`records`:** holds common columns (`id`, `account_id`, `object_type_id`, `status_id`, `title`, `due_at`, `project_id`, `parent_id`, FTS vectors) plus a flexible **`data` (`JSONB`)** document storing custom field values.
- **`data_tags`:** repeatable structured tabular rows attached to records (e.g., line items, work logs).
- **Server-Side Filter DSL:** Lists, Kanban boards, Gantt timelines, Calendar views, and smart task folders query `POST /api/records/search` and `POST /api/records/counts` using a unified Filter DSL with server-side RBAC enforcement and pagination.

---

## Transactional Outbox & Workflows Engine

Every state-changing mutation writes a row to `domain_events` and `outbox` **inside the same PostgreSQL transaction** (`apps/api/src/events.ts`).

The background worker (`apps/api/src/worker.ts` & `apps/api/src/workflows/`) consumes outbox events with at-least-once delivery semantics to drive:

- **Workflows engine (`apps/api/src/workflows/`):** trigger matching (`triggers.ts`), scheduled rules (`schedule.ts`), parent/child cascades (`cascade.ts`), permission-bounded action execution (`engine.ts`), and project automation rules (`project-rules.ts`).
- **Communication queues:** 30-second cancellable email send hold (`email/outbox-send.ts`), IMAP sync tickers, inbound bot processing, and outbound webhook delivery with retries and SSRF-safe HTTP (`security/outbound-http.ts`).
- **Notifications & SLA timers:** `@mention` alerts, digest builders, and support escalation tickers.

---

## MCP Server (JSON-RPC 2.0)

Mounted at `POST /api/mcp` (`apps/api/src/mcp/routes.ts`), the Model Context Protocol server exposes **85 tools** over HTTP JSON-RPC 2.0 (supporting protocol versions `2024-11-05` through `2025-11-25`):

- **Authentication:** Scoped API keys managed under authenticated session routes (`/api/mcp/keys`), separate from browser cookies. Keys carry an expiration date, a `role_limit` ceiling (`member` or `admin` — never `owner`), and an explicit `allowed_tools` allowlist.
- **Safety & Reliability:** IP rate limiting (60 req/min default), default `dry_run=true` previews on bulk/destructive mutations, 24-hour `idempotencyKey` deduplication (returning `idempotency_conflict` if reused with different arguments), and structured JSON-RPC `error.data` hints.
- **Documentation Sync:** `pnpm mcp:docs` auto-generates `docs/mcp-tools.md` directly from `apps/api/src/mcp/tools.ts` and `key-policy.ts`.

---

## Frontend Architecture & UI-Kit v2.3.0

`apps/web` is a Vue 3.5 + Vite 6 + Tailwind CSS v4 SPA built on Reka UI headless primitives and Tiptap 3 rich-text editing:

- **UI-Kit-First Design System (`@avateam/design-kit` v2.3.0):**
  - **23 registered UI primitives** under `apps/web/src/components/ui/` plus `GlassIcon` (24 entries in `UI_KIT_MANIFEST`).
  - **257 three-layer optical vector SVG glass icons** (`.v5b-gi-glass`, `.v5b-gi-stroke`, `.v5b-gi-accent`) with Light, Dark (`html.dark`), and High-Contrast (`html.hc`) token sets.
  - Interactive live showcase available inside the app at `#view=ui-kit`.
- **Interactive F1 Help Center:** 14 Markdown articles in `help/` paired with interactive Vue playground demos (`apps/web/src/help/demos/`).
- **Content Storage:** Files are stored content-addressed under `<FILES_DIR>/<aa>/<bb>/<sha256>` with database metadata and strict path-containment checks (`apps/api/src/files/storage.ts`).

---

## Community Edition (CE) / Enterprise Edition (EE) Boundary

AVATEAM maintains a clean separation between open-source core functionality and commercial Enterprise modules:

- **Community Edition (Apache-2.0):** This entire repository — metamodel core, CRM, mail, helpdesk, 1 Telegram bot, Dev Suite, Wiki, reports, basic workflows, BYOK AI assistant, 85-tool MCP server, TOTP 2FA, and PostgreSQL 16 RLS.
- **Enterprise Edition (`ee/`, Commercial License):** Distributed separately as an extension layer containing commercial connectors (1C:UNF, 1C:Accounting, DaData/EGRUL, Rostelecom PBX, multi-bot MAX/WhatsApp), DOCX template/redline automation, Monte Carlo forecasting, OSV security gates, org-wide MCP DLP governance, custom permission roles, IP allowlist, and `avateam_logs` Explorer.
- **Offline License Activation:** Enterprise modules verify an offline **Ed25519-signed license key** (`AVATEAM_LICENSE_KEY`) locally at startup — no external license server or telemetry call is required.
