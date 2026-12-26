# AVATEAM Editions (Open-Core Model)

AVATEAM follows an **Open-Core** model designed to keep the self-hosted **Community Edition (CE)** genuinely complete, unlimited in seats and records, and licensed under **Apache-2.0** forever — while funding long-term development through commercial **Pro** and **Enterprise** modules (`ee/`, proprietary license).

---

## Edition Comparison

| Area | Community Edition (`Apache-2.0`) | Pro (Commercial) | Enterprise (Commercial) |
|---|---|---|---|
| **Users, Teams & Records** | Unlimited | Unlimited | Unlimited |
| **Metamodel Core** (object types, custom fields, statuses, transitions, calculated fields, buttons) | Included | Included | Included |
| **Views** (Table, Kanban, Calendar, Gantt, Funnel, Overview, Chronicle) | Included | Included | Included |
| **Email Client** (IMAP/SMTP, Gmail/Microsoft/Yandex OAuth2, threads, rules, labels) | Included | Included | Included |
| **Calendar** (Google/Microsoft/Yandex/CalDAV/ICS sync) | Included | Included | Included |
| **Helpdesk & Knowledge Base** (ticket queue, SLA timers, Wiki & KB spaces) | Included | Included | Included |
| **Dev Suite Core** (projects, boards, sprints, backlog, roadmap, epics, ADR, GitLab links) | Included | Included | Included |
| **Built-in MCP Server** (`POST /api/mcp` JSON-RPC 2.0, personal scoped keys) | Core tools | + Contract tools | + Forecast, Action Audit & Activity |
| **No-Code Workflows** | Up to **5** active workflows | Unlimited (`workflows.unlimited`) | Unlimited |
| **RAG AI Agents** | Up to **3** agents | Unlimited (`ai.unlimited_agents`) | Unlimited |
| **Channel Bots** | **1** Telegram bot | Multi-bot: Telegram + MAX + WhatsApp (`channels.multibot`) | Multi-bot + Rostelecom telephony (`channels.rostelecom`) |
| **CRM Automation** (DaData enrichment, receivables/collections, data quality center, AI contact summary) | — | Included (`crm.*`) | Included |
| **Contracts & Word Templates** (DOCX templates, redline diff, 1C sync) | Print forms | Included (`contracts.*`) | Included |
| **Branded Email Signatures** | Standard email | Included (`mail.brands`) | Included |
| **Reports & Dev Exports** (report subscriptions, XLSX export, KB health, external bug capture) | Interactive reports + CSV | Included | Included |
| **Custom Roles & Field/Row Permissions** | Built-in RBAC (`owner`/`admin`/`member`) | Included (`security.custom_roles`, `security.field_row_perms`) | Included |
| **Finance & 1C OData Sync** (P&L, cashflow calendar, balances, reconciliation) | — | — | Included (`finance.onec`) |
| **Admin Mailbox Mirror** | — | — | Included (`mail.admin_mirror`) |
| **Executive Dev Analytics** (Monte-Carlo forecast, deliveries/promises, incidents MTTR, OSV security, agent analytics) | — | — | Included (`dev.*`) |
| **Enterprise Governance & Security** (MCP org policy, MCP action audit log, IP allowlist, user activity audit, App Logs UI, SSO) | Basic auth + 2FA TOTP + PostgreSQL RLS | + Custom roles | Included (`mcp.*`, `security.*`) |

---

## Community Edition Build Isolation

When building Community Edition (`AVATEAM_EDITION=community`, or inside the public GitHub repository where `ee/` does not exist):
- **Zero proprietary code is shipped:** neither `apps/api/ee/` nor `apps/web/ee/` exists in the public repository or compiled `dist/` bundles.
- **Zero phone-home / zero telemetry:** AVATEAM CE makes no outbound license checks or telemetry calls.
- **Clean degradation:** requests to commercial endpoints return `HTTP 402` (`EDITION_CAPABILITY_REQUIRED`), and the UI displays an informational edition card without blocking any CE workflow.

---

## Offline Ed25519 Licensing (Pro & Enterprise)

Commercial deployments validate signed offline license keys (`AVATEAM-LIC-1.<payload>.<signature>`) using standard Ed25519 cryptography (`node:crypto`) — no external license server or internet connectivity is required (air-gapped ready):

1. **Active:** Full read and write access to all capabilities included in the plan.
2. **Grace period (30 days after expiry):** Full access continues with an informational renewal banner for administrators.
3. **Expired (after 30-day grace):** Commercial modules transition cleanly to **read-only + export mode** (`GET`/`HEAD`/`OPTIONS` remain accessible; mutations return `HTTP 402`). You never lose access to your own data.

For commercial licensing, source-visible Enterprise NDA packages, or managed cloud hosting, see [avateam.ru/pricing](https://avateam.ru/pricing).
