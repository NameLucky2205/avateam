<div align="center">

# AVATEAM (Team ERP)

[![CI](https://github.com/NameLucky2205/avateam/actions/workflows/ci.yml/badge.svg)](https://github.com/NameLucky2205/avateam/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/NameLucky2205/avateam?color=16a34a)](https://github.com/NameLucky2205/avateam/releases)
[![Лицензия: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-2563eb.svg)](../../LICENSE)
[![Node.js 24 LTS](https://img.shields.io/badge/Node.js-24%20LTS-16a34a.svg)](../../.nvmrc)
[![PostgreSQL 16 + RLS](https://img.shields.io/badge/PostgreSQL-16%20RLS-336791.svg)](../../ARCHITECTURE.md)
[![Zero Telemetry](https://img.shields.io/badge/Telemetry-Zero-059669.svg)](#телеметрия)

[English](../../README.md) · **Русский**

**Self-hosted Open-Core ERP для команды: задачи, CRM, единая почта, обращения (Helpdesk), разработка, база знаний, ИИ-агенты и встроенный MCP-сервер на единой метамодели PostgreSQL 16.**

*Open source. Self-hosted. Ноль телеметрии. Без ограничений по пользователям и записям. Без внешних аккаунтов.*

[Демо за 60 секунд](#вариант-a--демо-за-60-секунд-demo-mode) · [Запуск на сервере](../../SELF_HOSTING.ru.md) · [Архитектура](../../ARCHITECTURE.md) · [Редакции (CE / Pro / EE)](../EDITIONS.md) · [Справочник MCP](../mcp-tools.md)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="../assets/hero-light.png">
  <img alt="Превью рабочего пространства AVATEAM — Канбан сделок и задач" src="../assets/hero-light.png" width="960">
</picture>

</div>

---

## С чем работает

`PostgreSQL 16 (RLS)` · `Docker Compose` · `IMAP / SMTP` · `Gmail / Microsoft 365 / Яндекс OAuth2` · `CalDAV / ICS` · `GitLab Webhooks` · `Model Context Protocol (MCP)` · `OpenAI / Anthropic / Ollama` · `Telegram Bot` · `HMAC Webhooks`

---

## Визуальный обзор и возможности Community Edition

<table>
  <tr>
    <td width="42%">
      <h3>Метамодель, CRM, задачи и Канбан</h3>
      <p>Настраивайте свои типы объектов, 25 типов полей (включая формулы <code>calc</code>), графы статусов и WIP-лимиты в PostgreSQL 16 JSONB с принудительной изоляцией Row-Level Security.</p>
      <p>Переключайтесь в один клик между Таблицей, Канбаном, Календарём, Гантом, Воронкой и Хроникой с сохранёнными фильтрами.</p>
    </td>
    <td width="58%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="../assets/hero-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="../assets/hero-light.png">
        <img alt="Канбан воронки продаж AVATEAM" src="../assets/hero-light.png" width="540">
      </picture>
    </td>
  </tr>
  <tr>
    <td>
      <h3>Единая почта и Helpdesk</h3>
      <p>Полноценный клиент IMAP/SMTP и OAuth2 (Google / Microsoft 365 / Яндекс) с 30-секундной отменой отправки, метками, привязкой писем к сделкам и контактам и быстрыми ответами.</p>
      <p>Рядом — очередь обращений SLA, приём заявок из Telegram-бота и База знаний (Wiki) с автоматическим скрытием случайно вставленных секретов.</p>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="../assets/mail-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="../assets/mail-light.png">
        <img alt="Единая почта AVATEAM" src="../assets/mail-light.png" width="540">
      </picture>
    </td>
  </tr>
  <tr>
    <td>
      <h3>Обзор KPI, Dev Suite и MCP-сервер</h3>
      <p>Виджеты показателей, «Мой день», календарь CalDAV/ICS и контур разработки (проекты, доски, спринты, бэклог, дорожная карта, эпики, ADR, GitLab-вебхуки).</p>
      <p>Встроенный JSON-RPC 2.0 <code>POST /api/mcp</code> (85 инструментов, ограниченные по ролям ключи, <code>dry_run</code>, учёт времени и токенов) для Claude Code, Cursor, Codex и Antigravity.</p>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="../assets/overview-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="../assets/overview-light.png">
        <img alt="Обзор показателей AVATEAM" src="../assets/overview-light.png" width="540">
      </picture>
    </td>
  </tr>
  <tr>
    <td>
      <h3>Прозрачный Open-Core без lock-in</h3>
      <p>Community Edition распространяется под <strong>Apache-2.0</strong> без ограничений по сотрудникам и записям, с нулём проприетарного кода и нулём телеметрии.</p>
      <p>Коммерческие Pro и Enterprise подключаются офлайн-лицензией Ed25519 (работа в закрытом контуре, 30 дней grace, переход в режим чтения и экспорта).</p>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="../assets/edition-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="../assets/edition-light.png">
        <img alt="Настройки редакции AVATEAM Community Edition" src="../assets/edition-light.png" width="540">
      </picture>
    </td>
  </tr>
</table>

---

## Подойдёт Вам, если

- Нужна **одна self-hosted платформа** вместо связки Jira + HubSpot + Zendesk + Notion + почтовый клиент.
- Критичен **контроль над данными**: вся база хранится в Вашем PostgreSQL 16 с принудительным RLS (`NOBYPASSRLS`).
- Нужен **безопасный доступ ИИ-агентов** к бэклогу, спринтам и вики по стандартному протоколу MCP.
- Важны **безлимитные пользователи и записи** в бесплатной Community Edition.
- Нужен **прозрачный TypeScript-монорепозиторий** (Vue 3 + Express + PostgreSQL) без закрытых бинарников.

## Чем AVATEAM НЕ является

| Если Вам нужно… | Граница ответственности |
|---|---|
| Облачный SaaS без обслуживания | Используйте управляемый хостинг или разверните `deploy-oss/` на одном VPS 4 ГБ. |
| Регламентированный бухучёт / 1С | AVATEAM ведёт операционную CRM, задачи и проекты; сверка с 1С вынесена в Enterprise. |
| Корпоративный мессенджер вместо Slack | Фокус — структурированные карточки, почтовые цепочки и обращения клиентов. |
| BI-хранилище произвольной аналитики | Встроенные отчёты закрывают операционные KPI; для BI подключайте Metabase/Grafana напрямую к PostgreSQL. |

---

## Быстрый старт

### Вариант A — Демо за 60 секунд (Demo Mode)

Запуск локальной ознакомительной копии с готовыми демо-командами, сделками, задачами, письмами, календарём и офлайн mock-ИИ (привязка строго к `127.0.0.1`):

```bash
git clone https://github.com/NameLucky2205/avateam.git
cd avateam
docker compose -f deploy-oss/docker-compose.demo.yml up -d --build
```

Откройте **http://127.0.0.1:8080** — логин `admin`, пароль `demo-admin-password`. Остановка с полной очисткой: `docker compose -f deploy-oss/docker-compose.demo.yml down -v`.

### Вариант B — Поручите установку Вашему ИИ-агенту

Откройте репозиторий в Claude Code, Codex, Cursor или Antigravity и дайте задачу:

> *«Прочитай `SELF_HOSTING.ru.md` и `AGENTS.md`, запусти `deploy-oss/setup.sh`, подними AVATEAM Community Edition локально и убедись, что `/api/health` отвечает `ok: true`».*

### Вариант C — Боевой Self-Hosting за 5 минут

```bash
cd deploy-oss
bash setup.sh        # сгенерирует стойкие пароли БД, шифрования, вебхуков и admin
docker compose up -d --build
```

Подробная инструкция, настройка TLS, резервное копирование и обновление: **[SELF_HOSTING.ru.md](../../SELF_HOSTING.ru.md)**.

---

## Редакции (Open-Core)

Community Edition распространяется под **Apache-2.0** без ограничений по сотрудникам и записям. Коммерческие редакции **Pro** и **Enterprise** работают на офлайн-ключах Ed25519 (без привязки к внешним серверам, 30-дневный льготный период, переход в режим чтения и экспорта после истечения).

| Возможность | Community (`Apache-2.0`) | Pro | Enterprise |
|---|:---:|:---:|:---:|
| Пользователи, команды и записи | Безлимит | Безлимит | Безлимит |
| Метамодель, виды, почта, календарь, Helpdesk, Dev Suite, Wiki, MCP | Да | Да | Да |
| Сценарии / RAG ИИ-агенты / Бот Telegram | 5 / 3 / 1 | Безлимит / Мультибот | Безлимит / Мультибот |
| DaData, дебиторка, качество данных, DOCX-договоры, кастомные роли и права полей | — | Да | Да |
| Финансы и 1С, зеркало почты, прогноз/сбои/OSV, аудит MCP, IP-allowlist | — | — | Да |

Подробное сравнение редакций: **[docs/EDITIONS.md](../EDITIONS.md)**.

---

## Телеметрия

**Ноль телеметрии.** AVATEAM Community Edition не отправляет никаких фоновых отчётов наружу и не требует внешних учётных записей.

---

## Документация и сообщество

- [Архитектура и RLS](../../ARCHITECTURE.md) · [Глоссарий](../glossary.md) · [Справочник MCP](../mcp-tools.md)
- [Дорожная карта](../../ROADMAP.md) · [История изменений](../../CHANGELOG.md) · [Гайд для агентов (`AGENTS.md`)](../../AGENTS.md)
- [Как внести вклад](../../CONTRIBUTING.ru.md) · [Кодекс поведения](../../CODE_OF_CONDUCT.md) · [Безопасность](../../SECURITY.md)
- [Лицензия Apache-2.0](../../LICENSE) · [NOTICE](../../NOTICE) · [Товарные знаки](../../TRADEMARKS.md) · [Лицензии сторонних пакетов](../../THIRD_PARTY_LICENSES.md)
