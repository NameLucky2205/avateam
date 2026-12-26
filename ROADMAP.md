# Public Roadmap

This roadmap outlines planned priorities for **AVATEAM (Team ERP)** across **Community Edition (Apache-2.0)** and **Enterprise Edition (`ee/`)**. Priorities evolve based on community feedback — feel free to open a Feature Request or GitHub Discussion to vote on items.

---

## Now (Active Focus)

### Community Edition (`Apache-2.0`)
- **Full UI Internationalization (`i18n`):** Extract hardcoded Russian UI strings into locale bundles, ship English (`en`) as a first-class UI language alongside Russian (`ru`), and make adding community translations straightforward.
- **One-Command Docker Self-Hosting Polish:** Streamlined `deploy-oss/` Compose profiles (combined and split API/worker), health checks, and automated backup helper docs.
- **Public OpenAPI & MCP Ergonomics:** Expanded OpenAPI endpoint documentation and cleaner external agent onboarding guides for Claude Code, Cursor, and Codex.

### Enterprise Edition (`ee/`)
- **Electronic Document Management (EDO):** Native document signing and exchange with **Kontur.Diadoc** and **Saby (SBIS)** using qualified electronic signatures (QES / КЭП).
- **Enterprise SSO:** SAML 2.0, OpenID Connect (OIDC), and LDAP / Active Directory synchronization with group-to-role mapping.

---

## Next

### Community Edition (`Apache-2.0`)
- **Visual Workflow Builder Enhancements:** Richer conditional branching, reusable action templates, and execution trace inspector for CE workflows.
- **Kanban, Gantt & Calendar UX Polish:** Multi-select bulk actions on boards, improved Gantt dependency editing, and faster keyboard navigation.
- **Plugin & Webhook Developer Kit:** Typed webhook event payloads, signed delivery verification helpers, and reference integration examples.
- **Mobile & Narrow-Viewport Polish:** Responsive refinements for task lists, deal cards, and inbox triage on phones and tablets.

### Enterprise Edition (`ee/`)
- **152-FZ Personal Data Compliance Console:** Consent registry, PII inventory mapping, retention policies, and exportable compliance reports.
- **Expanded 1C & Accounting Automation:** Automated bank statement matching, multi-company consolidation views, and budget variance alerts.

---

## Later / Exploring

- **Community Extension Marketplace:** Standardized manifest format for third-party field types, record widgets, and MCP tool packs.
- **Offline-First Progressive Web App (PWA) Caching:** Read-only offline access for tasks, wiki pages, and calendars.
- **Additional Locales:** Community-maintained translations beyond English and Russian once the `i18n` framework lands.

---

## How to Influence the Roadmap

1. Browse existing [Feature Requests](.github/ISSUE_TEMPLATE/feature_request.yml) and add your use case.
2. Propose architectural changes via an issue before opening large pull requests (see [CONTRIBUTING.md](CONTRIBUTING.md)).
