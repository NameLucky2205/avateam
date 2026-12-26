<div align="center">

# AVATEAM (Team ERP)

[![CI](https://github.com/NameLucky2205/avateam/actions/workflows/ci.yml/badge.svg)](https://github.com/NameLucky2205/avateam/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/NameLucky2205/avateam?color=16a34a)](https://github.com/NameLucky2205/avateam/releases)
[![Лицензия: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-2563eb.svg)](LICENSE)
[![Node.js 24 LTS](https://img.shields.io/badge/Node.js-24%20LTS-16a34a.svg)](.nvmrc)
[![PostgreSQL 16 + RLS](https://img.shields.io/badge/PostgreSQL-16%20RLS-336791.svg)](ARCHITECTURE.md)
[![Zero Telemetry](https://img.shields.io/badge/Telemetry-Zero-059669.svg)](#телеметрия)

[English](README.md) · **Русский** · [Полная версия в docs/](docs/readme/README.ru.md)

**Self-hosted Open-Core ERP для команды: задачи, CRM, единая почта, обращения (Helpdesk), разработка, база знаний, ИИ-агенты и встроенный MCP-сервер на единой метамодели PostgreSQL 16.**

*Open source. Self-hosted. Ноль телеметрии. Без ограничений по пользователям и записям. Без внешних аккаунтов.*

[Демо за 60 секунд](#демо-за-60-секунд-demo-mode) · [Запуск на сервере](SELF_HOSTING.ru.md) · [Архитектура](ARCHITECTURE.md) · [Редакции (CE / Pro / EE)](docs/EDITIONS.md) · [Справочник MCP](docs/mcp-tools.md)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.png">
  <img alt="Превью рабочего пространства AVATEAM — Канбан сделок и задач" src="docs/assets/hero-light.png" width="960">
</picture>

</div>

---

## Демо за 60 секунд (Demo Mode)

```bash
git clone https://github.com/NameLucky2205/avateam.git
cd avateam
docker compose -f deploy-oss/docker-compose.demo.yml up -d --build
```

Откройте **http://127.0.0.1:8080** (`admin` / `demo-admin-password`). Для боевого запуска используйте `cd deploy-oss && bash setup.sh && docker compose up -d --build` (подробнее в [SELF_HOSTING.ru.md](SELF_HOSTING.ru.md)).

## Телеметрия

**Ноль телеметрии.** AVATEAM Community Edition не отправляет никаких данных наружу и не требует внешних учётных записей.

Полная русскоязычная версия README со всеми разделами, скриншотами и таблицами: **[docs/readme/README.ru.md](docs/readme/README.ru.md)**.
