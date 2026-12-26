# Как внести вклад в AVATEAM

Спасибо за интерес к развитию **AVATEAM (Team ERP)**! Участвуя в проекте, Вы соглашаетесь с [Кодексом поведения](CODE_OF_CONDUCT.md).

English version: [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Два пути для Pull Request

### Путь 1 — Небольшие сфокусированные PR (без RFC)
Открывайте PR сразу, если это:
- Исправление ошибки с регрессионным тестом
- Улучшение документации, переводов или примеров
- Правки доступности (a11y) и визуальная полировка интерфейса
- Локальные улучшения тестов и инструментов разработки

### Путь 2 — Крупные архитектурные изменения и новые модули
Сначала откройте Issue / RFC для согласования дизайна и границ Community Edition ([docs/EDITIONS.md](docs/EDITIONS.md)), если изменение затрагивает:
- Новые таблицы БД или изменения ядра метамодели
- Аутентификацию, RBAC или политики PostgreSQL RLS
- Новые внешние интеграции или крупные пользовательские сценарии

---

## Локальный запуск для разработки

Требования: **Node.js 24 LTS** (`.nvmrc`), **pnpm 10.33.2**, **Docker** (PostgreSQL 16).

```bash
cp .env.example .env
pnpm install
pnpm dev
```

Команда поднимает PostgreSQL 16, накатывает `packages/db/migrations/0001_baseline.sql`, запускает сиды, собирает `@avateam/design-kit` и стартует API (`:4000`) и Web (`:5173`). Заполнить синтетические демо-данные: `pnpm db:demo`.

---

## Чек-лист перед открытием PR

1. **Проверки и тесты:**
   ```bash
   pnpm --filter @avateam/design-kit build
   pnpm -r typecheck
   pnpm lint
   pnpm --filter @avateam/shared test
   pnpm --filter @avateam/web test
   pnpm --filter @avateam/api test
   ```
2. **PostgreSQL RLS:** Все таблицы аккаунта должны соблюдать Row-Level Security (`account_id`) и обращаться к БД через `pool.query` в контексте `runWithAccount(...)`.
3. **Чистота кода:** Без секретов, реальных ПДн, приватных IP и доменов — в тестах используйте `@example.com` и синтетические реквизиты.
4. **Формат коммитов:** Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`).
5. **Лицензия:** Все правки принимаются под лицензией [Apache-2.0](LICENSE).
