# Changelog

All notable changes to **AVATEAM (Team ERP) Community Edition** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
