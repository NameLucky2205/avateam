<div align="center">

# AVATEAM (Team ERP)

[![CI](https://github.com/NameLucky2205/avateam/actions/workflows/ci.yml/badge.svg)](https://github.com/NameLucky2205/avateam/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/NameLucky2205/avateam?color=16a34a)](https://github.com/NameLucky2205/avateam/releases)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-2563eb.svg)](LICENSE)
[![Node.js 24 LTS](https://img.shields.io/badge/Node.js-24%20LTS-16a34a.svg)](.nvmrc)
[![PostgreSQL 16 + RLS](https://img.shields.io/badge/PostgreSQL-16%20RLS-336791.svg)](ARCHITECTURE.md)
[![Zero Telemetry](https://img.shields.io/badge/Telemetry-Zero-059669.svg)](#telemetry)

**English** · [Русский](docs/readme/README.ru.md)

**Self-hosted Open-Core Team ERP uniting Tasks, CRM, Unified Mail, Helpdesk, Dev Suite, Wiki, AI Agents, and a built-in MCP Server on a single PostgreSQL 16 metamodel.**

*Open source. Self-hosted. Zero telemetry. Unlimited users & records. No external account required.*

[60s Test-Drive](#option-a--60-second-test-drive-demo-mode) · [Self-Hosting](SELF_HOSTING.md) · [Architecture](ARCHITECTURE.md) · [Editions (CE vs Pro/EE)](docs/EDITIONS.md) · [MCP Reference](docs/mcp-tools.md)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.png">
  <img alt="AVATEAM Open-Core Workspace — CRM & Tasks Kanban Board" src="docs/assets/hero-light.png" width="960">
</picture>

</div>

---

## Works With

`PostgreSQL 16 (RLS)` · `Docker Compose` · `IMAP / SMTP` · `Gmail / Microsoft 365 / Yandex OAuth2` · `CalDAV / ICS` · `GitLab Webhooks` · `Model Context Protocol (MCP)` · `OpenAI / Anthropic / Ollama` · `Telegram Bot` · `HMAC Outbound Webhooks`

---

## Visual Tour & Core Capabilities

<table>
  <tr>
    <td width="42%">
      <h3>Metamodel CRM, Tasks &amp; Kanban</h3>
      <p>Define custom object types, 25 typed fields (including <code>calc</code> formulas), status graphs, and WIP limits stored in PostgreSQL 16 JSONB with enforced Row-Level Security.</p>
      <p>Switch seamlessly between Table, Kanban, Calendar, Gantt, Sales Funnel, and Chronicle views with saved shared filters.</p>
    </td>
    <td width="58%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.png">
        <img alt="AVATEAM Kanban Pipeline" src="docs/assets/hero-light.png" width="540">
      </picture>
    </td>
  </tr>
  <tr>
    <td>
      <h3>Unified Mail &amp; Helpdesk</h3>
      <p>Built-in IMAP/SMTP and Google / Microsoft 365 / Yandex OAuth2 client with 30-second undo-send, labels, thread linking to Deals/Contacts/Tickets, and inline quick replies.</p>
      <p>Pair with the built-in SLA Helpdesk queue, Telegram bot intake, and Knowledge Base Wiki with automatic secret-paste protection.</p>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/mail-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/mail-light.png">
        <img alt="AVATEAM Unified Mail" src="docs/assets/mail-light.png" width="540">
      </picture>
    </td>
  </tr>
  <tr>
    <td>
      <h3>Executive Overview, Dev Suite &amp; MCP</h3>
      <p>Real-time KPI widgets, personal agenda, CalDAV/ICS calendar sync, plus full Dev Suite (projects, boards, sprints, backlog triage, roadmap, epics, ADR logs, GitLab webhooks).</p>
      <p>Connect Claude Code, Cursor, Codex, or Antigravity via the built-in JSON-RPC 2.0 <code>POST /api/mcp</code> server (85 tools, scoped keys, <code>dry_run</code> previews, and time/token tracking).</p>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/overview-light.png">
        <img alt="AVATEAM Executive Overview" src="docs/assets/overview-light.png" width="540">
      </picture>
    </td>
  </tr>
  <tr>
    <td>
      <h3>Transparent Open-Core (Zero Lock-In)</h3>
      <p>Community Edition is <strong>Apache-2.0</strong> with unlimited users, teams, and records, zero proprietary blobs, and zero outbound phone-home calls.</p>
      <p>Commercial Pro &amp; Enterprise tiers unlock via offline Ed25519-signed license files (air-gapped ready, 30-day grace, read-only export degradation).</p>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/edition-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/edition-light.png">
        <img alt="AVATEAM Community Edition Settings" src="docs/assets/edition-light.png" width="540">
      </picture>
    </td>
  </tr>
</table>

---

## Is Right for You If

- You want **one self-hosted workspace** instead of stitching together Jira + Linear + HubSpot + Zendesk + Notion + Roundcube.
- You require **strict data sovereignty** — every byte lives in your own PostgreSQL 16 database with enforced Row-Level Security (`NOBYPASSRLS`).
- You want **AI coding agents** connected directly to your real backlog, sprints, and wiki over standard MCP with role-scoped keys.
- You need **unlimited users and records** without per-seat SaaS tax in Community Edition.
- You prefer a **clean, auditable TypeScript monorepo** (Vue 3 + Express + PostgreSQL) with zero hidden proprietary blobs.

## What AVATEAM Is NOT

| If you need… | Better fit / Scope |
|---|---|
| A hosted multi-region SaaS with zero ops | Use managed hosting or deploy `deploy-oss/` on a single 4 GB VPS. |
| Statutory accounting / payroll ledger | AVATEAM manages operational CRM/tasks/projects; ERP/1C financial sync lives in Enterprise. |
| A real-time Slack/Discord chat replacement | AVATEAM focuses on structured record feeds, email threads, and customer channels. |
| A low-code BI data warehouse | Built-in reports cover operational KPIs and funnels; connect Metabase/Grafana directly to PostgreSQL for ad-hoc BI. |

---

## Quickstart

### Option A — 60-Second Test-Drive (Demo Mode)

Evaluate the entire platform locally with synthetic demo teams, deals, tasks, emails, calendar events, and an offline mock AI assistant (binds strictly to `127.0.0.1`):

```bash
git clone https://github.com/NameLucky2205/avateam.git
cd avateam
docker compose -f deploy-oss/docker-compose.demo.yml up -d --build
```

Open **http://127.0.0.1:8080** — sign in with `admin` / `demo-admin-password`. Tear down cleanly anytime with `docker compose -f deploy-oss/docker-compose.demo.yml down -v`.

### Option B — Just Ask Your Coding Agent

Point Claude Code, Codex, Cursor, or Antigravity at this repository and run:

> *"Read `SELF_HOSTING.md` and `AGENTS.md`, run `deploy-oss/setup.sh`, start AVATEAM Community Edition locally, and verify `/api/health` returns `ok: true`."*

### Option C — Production Self-Hosting (5 Minutes)

```bash
cd deploy-oss
bash setup.sh        # generates strong DB, encryption, webhook & admin secrets
docker compose up -d --build
```

Full deployment guide, reverse-proxy TLS setup, backups, and upgrades: **[SELF_HOSTING.md](SELF_HOSTING.md)** ([на русском](SELF_HOSTING.ru.md)).

---

## Editions (Open-Core)

AVATEAM Community Edition is **Apache-2.0**, unlimited in users and records, and free to self-host forever. Commercial **Pro** and **Enterprise** tiers fund ongoing development via offline Ed25519-signed licenses (air-gapped ready, 30-day grace, read-only export degradation — never lock-in).

| Feature | Community (`Apache-2.0`) | Pro | Enterprise |
|---|:---:|:---:|:---:|
| Unlimited Users, Teams & Records | Yes | Yes | Yes |
| Core Metamodel, Views, Mail, Calendar, Helpdesk, Dev Suite, Wiki, MCP | Yes | Yes | Yes |
| No-Code Workflows / RAG Agents / Telegram Bot | 5 / 3 / 1 | Unlimited / Multi-bot | Unlimited / Multi-bot |
| DaData, Collections, Data Quality, DOCX Contracts, Custom Roles & Field Perms | — | Yes | Yes |
| Finance & 1C Sync, Mailbox Mirror, Dev Forecast/Incidents/OSV, MCP Org Audit, IP Allowlist | — | — | Yes |

Full comparison & offline Ed25519 licensing details: **[docs/EDITIONS.md](docs/EDITIONS.md)**.

---

## Telemetry

**Zero telemetry.** AVATEAM Community Edition makes no outbound phone-home calls, collects no usage analytics, and requires no external account or license server.

---

## Documentation & Community

- [Architecture & RLS Security](ARCHITECTURE.md) · [Glossary](docs/glossary.md) · [MCP Tools Reference](docs/mcp-tools.md)
- [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Agent Guide (`AGENTS.md`)](AGENTS.md)
- [Contributing](CONTRIBUTING.md) ([на русском](CONTRIBUTING.ru.md)) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security Policy](SECURITY.md)
- [Apache-2.0 License](LICENSE) · [Notice](NOTICE) · [Trademarks](TRADEMARKS.md) · [Third-Party Licenses](THIRD_PARTY_LICENSES.md)
