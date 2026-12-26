# Contributing to AVATEAM

Thank you for contributing to **AVATEAM (Team ERP)**! By participating, you agree to abide by our [Code of Conduct](CODE_OF_CONDUCT.md).

Русская версия: [CONTRIBUTING.ru.md](CONTRIBUTING.ru.md).

---

## Two Paths for Contributions

### Path 1 — Small, Focused Pull Requests (Fast Track)
No RFC needed — open a PR directly for:
- Bug fixes with a regression test
- Documentation, translations, or typo fixes
- UI accessibility, polish, or design-kit fixes
- Self-contained integration fixes or new unit tests

### Path 2 — Larger Architectural Changes & New Modules
Open a GitHub Issue / RFC **before** writing significant code when proposing:
- New database tables or metamodel schema changes
- New authentication, RBAC, or RLS security mechanisms
- New external integrations or major UI workflows
- Anything that touches the Community Edition vs Pro/Enterprise boundary (see [docs/EDITIONS.md](docs/EDITIONS.md))

---

## Local Development Setup

Requirements: **Node.js 24 LTS** (`.nvmrc`), **pnpm 10.33.2**, **Docker** (PostgreSQL 16).

```bash
cp .env.example .env
pnpm install
pnpm dev
```

This starts PostgreSQL 16, applies `packages/db/migrations/0001_baseline.sql`, seeds base data, builds `@avateam/design-kit`, and runs API (`:4000`) + Web (`:5173`). To populate synthetic demo records: `pnpm db:demo`.

---

## Pull Request Checklist

1. **Tests:** Add unit or integration tests covering your change. Run:
   ```bash
   pnpm --filter @avateam/design-kit build
   pnpm -r typecheck
   pnpm lint
   pnpm --filter @avateam/shared test
   pnpm --filter @avateam/web test
   pnpm --filter @avateam/api test
   ```
2. **Database & RLS:** Every multi-tenant table must enforce PostgreSQL Row-Level Security (`account_id`) and query through `pool.query` inside `runWithAccount(...)` — never bypass RLS in request handlers.
3. **CE Hygiene:** Never commit secrets, real personal data, private IPs, or proprietary `ee/` references. Use synthetic `@example.com` and RFC 5737 fixtures in tests.
4. **Commit Messages:** Use Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`).
5. **Licensing:** Contributions to this repository are licensed under the [Apache License, Version 2.0](LICENSE).
