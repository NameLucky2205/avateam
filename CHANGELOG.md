# Changelog

All notable changes to **AVATEAM (Team ERP) Community Edition** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.2] - 2026-12-31

Release featuring **UI-Kit v2.4.0** (full WCAG 2.2 AA/AAA contrast compliance and zero screen drift), transactional concurrency and export reliability fixes, self-hosted polish, and defense-in-depth security hardening across mail, AI/MCP, attachments, and bind controls.

### Added

- **UI-Kit v2.4.0 (`@avateam/design-kit`):** New `<Switch>` primitive (`44×24px` on `reka-ui`), updated Light/Dark/High-Contrast tokens and focus rings, 25/25 primitives covered in the live showcase, and zeroed UI-Kit CI guardrails across all web screens.
- **Explicit HTTP Bind Host (`API_HOST`):** Added `API_HOST` support in the API server (`127.0.0.1` recommended for bare-metal deployments behind a local reverse proxy; Docker image defaults to `0.0.0.0`).
- **Pre-Release SemVer Support:** `tools/release-notes.mjs` and `.github/workflows/release.yml` now support prerelease tags (`vX.Y.Z-rc.N`) and automatically mark prerelease GitHub Releases.

### Fixed

- Hardened 1C contract manual link/unlink against TOCTOU races (`FOR UPDATE`), switched own-profile saves to diff-only `PATCH` payloads, fixed Unicode surrogate-pair truncation in JSON/ZIP export filenames, wrapped Git repository primary switching in an atomic transaction, aligned `/api/ai/export/anonymized` response headers with JSON output, defaulted new AI Provider forms to `openai`, and probed `/widgets/AvateamWidgets.zip` in Mac Widgets settings so self-hosted instances without the optional macOS bundle display an informational banner instead of a broken download link.

### Security

- **IMAP APPEND SSRF & Timeouts:** Enforced `assertPublicHost` and explicit IMAP connection/greeting/socket timeouts before `ImapFlow` connects in `appendToServerSent`.
- **AI & QuickJS Sandbox Limits:** Added rate limiters on `/api/ai/chat`, `/api/ai/agents/:id/run`, and `/api/mcp/skills/:id/run`, plus a process-wide QuickJS-WASM concurrency semaphore (`MAX_CONCURRENT_SANDBOXES = 6`, HTTP `429`).
- **Per-Export HMAC Trace Pseudonymization:** Replaced unsalted SHA-256 with per-export random-key HMAC-SHA256 in anonymized AI trace exports.
- **Comment HTML, OSV Bounds, MIME Sniffing & Inline CSP:** Hardened client comment `<input>` normalization and stripped arbitrary `class` attributes, bounded nested OSV ingest arrays, enforced magic-byte image sniffing for MCP attachments and channel file MIME sanitization, and added `Content-Security-Policy: default-src 'none'; sandbox` on inline uploaded file responses.

## [1.1.1] - 2026-12-31

Comprehensive quality, security, and usability patch release resolving **255+ QA issues across all 16 modules**, introducing the account-scoped **AI Providers Registry**, and tightening RBAC, SSRF, CSV, and multi-tenant isolation.

### Added

- **Account-Scoped AI Providers Registry & Traces (`0001_baseline.sql`):** Configure multiple AI providers (`openai`, `anthropic`, `openai-compatible`) per account in Administration with AES-256-GCM encrypted API keys, SSRF outbound URL allowlist (`AI_PROVIDER_ALLOWLIST`), per-agent provider overrides, atomic `ai_action_proposals` confirmation, and structured AI execution traces.
- **Plain-Text Full-Text Search for Record Pages (`record_pages`):** Indexed `plain` column for fast, accurate full-text search across long-form record documents alongside sanitized HTML rendering.
- **Full EN i18n Parity:** Completed English translations across the AI Providers admin panel, notifications, mail composer, Gantt/Calendar views, and newly added QA dialogs.

### Fixed

- **Shell, Navigation, Notifications & Responsive UI:** Fixed popover viewport clipping ("Mark all read"), focus traps, modal Escape handling, sidebar/header overflow on narrow viewports (320–375 px), mobile mail composer wrapping, multi-tab state sync, and UI-Kit focus/disabled states across Light/Dark themes.
- **Records, Tasks, Subtasks, Recurrence & Editor:** Unified project-visibility scoping across Gantt, boards, search, and links; fixed status transition graphs for custom and orphan statuses; stabilized recurring task generation, checklist reordering, optimistic concurrency checks, and rich-text paste/attachment handling.
- **CRM, Deals, Counterparties & Contracts:** Fixed counterparty requisites validation (INN/KPP/BIK), contract lifecycle transitions, deal funnel stage filtering, meeting date/timezone handling, and branch-aware contract creation.
- **Mail, Helpdesk, Calendar & Integrations:** Fixed replying to own sent messages, stale autocomplete race conditions on fast typing, Outlook `replmarker`/`[cid:...]` cleanup, RFC 5545/6868 ICS `CN` encoding and C0/DEL stripping, SLA pause/resume math, and webhook/channel delivery error handling.
- **Reports, Dashboards, Formulas & CSV Import/Export:** Fixed `calc` formula recomputation and dependency ordering, CSV formula-injection neutralization with round-trip apostrophe handling, composite/date/checkbox CSV validation, and row-cap enforcement (`MAX_IMPORT_ROWS = 5000`).
- **AI Assistant, 85 MCP Tools & Document Workflows:** Hardened atomic `/ai/act` action claims, agent model/temperature propagation, MCP `attach_file` size limits, atomic `triage_record`, QuickJS Code Mode sandbox bounds, atomic file storage writes, and hidden-field enforcement in document templates.

### Security

- **Fail-Closed RBAC & Multi-Tenant Isolation:** Enforced fail-closed `actor` checks across dashboards, overview drilldowns, audit logs (`account_id` + `lower(login)`), payments, and CSV assignee lookups (blocking email enumeration for non-admin/client callers).
- **Auth & Identity Hardening:** Enforced global case-insensitive login/email uniqueness with `FOR UPDATE` + deterministic advisory locks, session revocation + security audit events on email changes, password length caps prior to `scrypt`, and strict IPv4/IPv6 CIDR validation in IP allowlists.
- **Outbound SSRF & Sanitization Hygiene:** Enforced private-network SSRF protection for AI provider URLs with explicit server-side allowlist, stripped internal fixtures from public tests, and hardened `verify-clean.mjs` to catch regex-escaped production IPs.

## [1.1.0] - 2026-12-27

Full bilingual **English + Russian (`EN / RU`)** localization across the entire **AVATEAM (Team ERP) Community Edition** platform, defaulting to English (`en`) and `$ USD` for Community Edition and the 60-second Docker Demo.

### Added

- **Full Bilingual i18n Architecture (`@avateam/shared/i18n`):** Leaf i18n engine (`t`, `tc`, `tp`, `i18n`), locale-aware `formatMoney`, `formatDate`, `formatNumber`, and `compareLocaleStrings`, plus a lazy-loaded English catalog (`@avateam/shared/i18n/en`, 13,900+ verified keys across 37 domain shards) that adds zero critical-path bundle overhead for Russian instances.
- **Live `EN / RU` Language Switcher:** Instant reactive language switching on the Login screen, User Avatar dropdown, and My Profile settings, persisted per user in PostgreSQL (`0368_user_locale.sql` -> `users.locale`) and synced with the API via `X-Locale` header and `AsyncLocalStorage` (`client-locale.ts`).
- **All 16 CE Modules, API, AI & 85 MCP Tools in English:** Complete English UI across Tasks, CRM/Deals, Unified Mail, Helpdesk, Dev Suite, Wiki, Calendar, Documents, Reports, Activity Log, AI Assistant (`MockAiProvider` + EN system prompts), Settings, Administration, UI-Kit (`@avateam/design-kit`), Zod validation errors, notifications, CSV exports, and English MCP tool descriptions (`docs/mcp-tools.md`).
- **International English Seed & 60s Demo (`USD`):** `seed.mjs`, `seed-teams.mjs`, and `seed-demo.mjs` default to English object types, workflow stages, synthetic international companies/contacts/emails/tasks, and `$ USD` amounts when `AVATEAM_EDITION=community` or `AVATEAM_DEFAULT_LOCALE=en`.
- **English F1 Help Center (`help/en/*.md`):** All 14 interactive F1 Help Center articles and all 14 embedded UI playgrounds translated to English with live locale switching.
- **Automated i18n CI Gate (`pnpm i18n:check`):** Enforces 100% catalog coverage, `{placeholder}` parity, zero stray Cyrillic in EN translations, and zero unwrapped UI strings.

### Fixed

- Guarded Enterprise-only API probes (`/api/document-workflows/onec` and `/api/admin/users/presence`) with `hasCapability(...)` in Community Edition to eliminate console `402` warnings.

## [1.0.1] - 2026-12-26

Security hardening and release pipeline fix for **AVATEAM (Team ERP) Community Edition**.

### Security

- Upgraded `zod` to `4.6.7`, `vitest` and `@vitest/coverage-v8` to `4.1.12`, and enforced safe transitive minimums (`tinypool >= 2.1.2`, `minimatch >= 11.0.8`, `glob >= 13.0.7`) to close all reported Dependabot security alerts.

### Fixed

- Restricted `actions/download-artifact@v4` in the GitHub Release workflow with `pattern: digest-*` so Buildx `.dockerbuild` artifacts are skipped when assembling release image digests and checksums.

## [1.0.0] - 2026-12-26

Initial public open-source release of **AVATEAM (Team ERP) Community Edition** under the **Apache License, Version 2.0** (unlimited users and unlimited records).

### Added

- **Metamodel Core:** Custom object types, 25 field types (including `calc` formulas and composite JSONB fields), configurable status sets with transition graphs and WIP limits, Planners, Data Tags, server-side Filter DSL, PostgreSQL FTS, SHA-256 content-addressed file storage, CSV import/export, Kanban, Gantt, Calendar, and `⌘K` global search.
- **16 Functional Modules:**
  - Core & Metamodel, Tasks & Subtasks, Time Tracking, Boards & Dev Suite, Deals & CRM, Counterparties & Contacts, Contracts & Documents, Helpdesk & SLA, Mail & Integrations, Channels & Bots (1 Telegram bot included), AI Assistant & MCP, Calendar & Timezones, Reports & Analytics, Import & Data, Permissions & Security, Shell & F1 Help Center.
- **Dev Suite & Knowledge Base:** Boards, sprints, milestones, backlog, roadmap, intake triage, ideas, epics, ADRs, QA tracking, release management, GitLab webhooks (`git_links`), bug tracker, and full Wiki/KB with revision history, diffs, and automatic secret-paste hiding.
- **Mail & Helpdesk:** Full IMAP/SMTP and Google/Microsoft/Yandex OAuth client, 30-second cancellable send hold, thread view, filter rules, CalDAV/ICS calendar sync, record-scoped inbox, and core Helpdesk queue.
- **AI Assistant & 85-Tool MCP Server:** Built-in BYOK OpenAI-compatible AI Assistant with human-in-the-loop action confirmation (`/ai/act`), up to 3 RAG agents, and a JSON-RPC 2.0 MCP server (`POST /api/mcp`) with 85 auto-documented tools, scoped API keys, `dry_run` previews, `idempotencyKey` replay protection, and time/token logging.
- **UI-Kit v2.3.0 (`@avateam/design-kit`):** 23 registered UI primitives + `GlassIcon` (24 catalog entries in `UI_KIT_MANIFEST`), 257 three-layer optical vector SVG glass icons, Vue 3 components, framework-agnostic Web Components (`./elements`), CLI (`avateam-design-kit`), and Light / Dark / High-Contrast themes.
- **Interactive F1 Help Center:** 14 built-in help articles (`help/*.md`) with embedded interactive UI playgrounds.
- **Security & Self-Hosting:** PostgreSQL 16 Row-Level Security (`avateam_app`), AES-256-GCM credential encryption, `scrypt` (`N=65536`) password hashing, personal TOTP 2FA, SSRF IP-pinning, fail-closed production startup, combined or split API/worker process roles (`AVATEAM_PROCESS_ROLE`), and public Docker self-hosting documentation.
