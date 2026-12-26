## Summary

<!-- Describe what this PR changes and why. Link related issues: Closes #123 -->

## Type of Change

- [ ] Bug fix (`fix:`)
- [ ] New feature (`feat:`)
- [ ] Refactoring (`refactor:`)
- [ ] Documentation / Localization (`docs:`)
- [ ] Tests / CI (`test:` / `ci:`)

## Verification

<!-- Describe how you tested this change locally -->

- [ ] `pnpm --filter @avateam/design-kit build`
- [ ] `pnpm -r typecheck`
- [ ] `pnpm lint`
- [ ] Relevant test suites pass (`shared`, `design-kit`, `web`, `api`)
- [ ] Verified UI/API behavior manually (screenshots attached if UI changed)

## Security & Checklist

- [ ] Commits include DCO `Signed-off-by:` trailer (`git commit -s`)
- [ ] No secrets, `.env` files, or real personal data included
- [ ] All SQL queries are parameterized and respect PostgreSQL RLS (`avateam_app`)
- [ ] UI changes reuse `@avateam/design-kit` / `@/components/ui/*` primitives and work in Light, Dark, and High-Contrast themes
- [ ] If MCP tools changed, `pnpm mcp:docs` was run and `pnpm mcp:docs:check` passes
