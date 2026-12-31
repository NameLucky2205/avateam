# Руководство по развёртыванию (Self-Hosting)

> English version: [SELF_HOSTING.md](SELF_HOSTING.md)

Инструкция по боевому развёртыванию **AVATEAM (Team ERP) Community Edition** на собственном сервере: Docker Compose, TLS через Caddy или Nginx, PostgreSQL 16 с Row-Level Security (`avateam_app`), шифрование секретов, резервное копирование и переход с CE на Enterprise Edition (`ee/`).

---

## 1. Системные требования

- **ОС:** Linux (`x86_64` или `arm64`), Docker 24+ и Docker Compose v2 (либо Node.js 24 LTS `>=22.23.5`, pnpm `10.33.2` и PostgreSQL 16 при установке напрямую на хост).
- **Ресурсы (малая и средняя команда):** 2–4 vCPU, 4–8 ГБ ОЗУ, от 20 ГБ SSD (плюс место под вложения `FILES_DIR` и бэкапы).
- **Кодировка PostgreSQL:** строго `UTF8` (обязательно для полнотекстового поиска по русскому тексту и индексов JSONB).

---

## 2. Генерация обязательных секретов

В режиме `NODE_ENV=production` сервер работает по принципу **fail-closed**: API откажется запускаться без явных `DATABASE_URL`, `APP_DATABASE_URL` и `APP_ENCRYPTION_KEY`, а входящие вебхуки вернут `503` без `INBOUND_WEBHOOK_SECRET`.

Сгенерируйте криптографически стойкие значения на сервере:

```bash
# 32-байтный hex-ключ AES-256-GCM (шифрование паролей почтовых ящиков и интеграций)
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

# Пароли БД и секреты вебхуков
openssl rand -hex 24   # POSTGRES_PASSWORD (роль-владелец `avateam`)
openssl rand -hex 24   # AVATEAM_APP_PASSWORD (роль с RLS `avateam_app`)
openssl rand -hex 24   # INBOUND_WEBHOOK_SECRET
openssl rand -hex 24   # CALENDAR_OAUTH_SECRET (если подключается Google OAuth)
```

Создайте `.env` на основе `.env.example` и ограничьте права (`chmod 600 .env`):

```ini
NODE_ENV=production
# При установке напрямую на хост за локальным прокси раскомментируйте, чтобы слушать только loopback (Docker Compose фиксирует 0.0.0.0)
# API_HOST=127.0.0.1
API_PORT=4000
WEB_URL=https://erp.example.com

# Роль-владелец (миграции, сиды и поиск пользователя при входе)
DATABASE_URL=postgres://avateam:STRONG_OWNER_PASSWORD@db:5432/avateam

# Роль приложения (NOSUPERUSER, NOBYPASSRLS — применяет PostgreSQL RLS)
APP_DATABASE_URL=postgres://avateam_app:STRONG_APP_PASSWORD@db:5432/avateam

# Мастер-ключ шифрования секретов (64 hex-символа)
APP_ENCRYPTION_KEY=<generate-64-hex-chars-placeholder>

# Общий секрет входящих вебхуков
INBOUND_WEBHOOK_SECRET=REPLACE_WITH_RANDOM_HEX

# Пароль владельца admin при первом `pnpm db:seed`
ADMIN_PASSWORD=REPLACE_WITH_STRONG_ADMIN_PASSWORD

# Каталог файлового хранилища SHA-256
FILES_DIR=/var/lib/avateam/files

# Роль процесса: combined | api | worker
AVATEAM_PROCESS_ROLE=combined
```

---

## 3. Развёртывание через Docker Compose

### Первый запуск и миграции

Рекомендуемый способ — `cd deploy-oss && bash setup.sh && docker compose up -d --build` (сервис `migrate` автоматически выполняет `wait.mjs`, `migrate.mjs`, `rotate-app-password.mjs`, `seed.mjs` и `seed-teams.mjs`).

Если выполнять шаги вручную через `deploy-oss/docker-compose.yml`:

```bash
# 1. Запустить PostgreSQL 16 (UTF-8)
docker compose -f deploy-oss/docker-compose.yml up -d postgres

# 2. Применить SQL-миграции, сиды и смену пароля avateam_app (идемпотентно)
docker compose -f deploy-oss/docker-compose.yml run --rm migrate

# 3. Запустить приложение (API + Web)
docker compose -f deploy-oss/docker-compose.yml up -d --build
```

### Опционально: разделение API и фонового воркера

Для масштабирования можно поднять два контейнера из одного образа:

- **Сервис API:** `AVATEAM_PROCESS_ROLE=api`, команда `node apps/api/dist/server.js`
- **Сервис воркера:** `AVATEAM_PROCESS_ROLE=worker`, команда `node apps/api/dist/worker-entry.js` (рекомендуется 1 реплика для планировщиков)

### Обязательные постоянные тома

Выносите за пределы эфемерных контейнеров:
1. **Данные PostgreSQL** (`/var/lib/postgresql/data`)
2. **Хранилище файлов** (`FILES_DIR`, например `/var/lib/avateam/files`)

---

## 4. Смена пароля роли `avateam_app`

Начальная миграция создаёт роль приложения `avateam_app` (`NOSUPERUSER`, `NOBYPASSRLS`). В боевом окружении **обязательно смените её пароль сразу после первого прогона миграций**:

```bash
docker compose -f deploy-oss/docker-compose.yml exec postgres \
  psql -U avateam -d avateam -c "ALTER ROLE avateam_app WITH PASSWORD 'YOUR_NEW_STRONG_APP_PASSWORD';"
```

1. Пропишите новый пароль в `APP_DATABASE_URL` внутри `.env`.
2. Перезапустите контейнеры API и воркера (`docker compose -f deploy-oss/docker-compose.yml up -d --force-recreate api worker`).
3. Убедитесь, что логи чистые и `GET /api/health` отвечает `200 OK`.

> **Важно:** Не меняйте `APP_ENCRYPTION_KEY` без плановой перешифровки — без прежнего ключа сохранённые в БД пароли ящиков (`enc:v1:...`) перестанут расшифровываться.

---

## 5. Настройка TLS (обратный прокси)

Публикуйте порт API только на `127.0.0.1:4000` (при установке без Docker задайте `API_HOST=127.0.0.1`; внутри Docker-образа по умолчанию используется `API_HOST=0.0.0.0` во внутренней сети контейнеров) — не открывайте PostgreSQL `5432` и голый HTTP в интернет — а HTTPS терминируйте на Caddy или Nginx.

### Вариант А: Caddy (автоматический HTTPS)

```caddyfile
erp.example.com {
    encode zstd gzip

    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        X-Frame-Options "SAMEORIGIN"
        Referrer-Policy "strict-origin-when-cross-origin"
    }

    handle /api/* {
        reverse_proxy 127.0.0.1:4000
    }

    handle {
        root * /srv/avateam/web-dist
        try_files {path} /index.html
        file_server
    }
}
```

### Вариант Б: Nginx (с Let's Encrypt / Certbot)

```nginx
server {
    listen 80;
    server_name erp.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name erp.example.com;

    ssl_certificate     /etc/letsencrypt/live/erp.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/erp.example.com/privkey.pem;

    client_max_body_size 50m;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    root /srv/avateam/web-dist;
    index index.html;

    location /api/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
        proxy_buffering off;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

---

## 6. Резервное копирование и восстановление

Сохраняйте **одновременно** дамп PostgreSQL и каталог `FILES_DIR`, чтобы метаданные вложений в БД совпадали с файлами SHA-256 на диске.

### Создание бэкапа

```bash
BACKUP_DIR="/var/backups/avateam/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

# 1. Дамп PostgreSQL в custom-формате
docker compose -f deploy-oss/docker-compose.yml exec -T db \
  pg_dump -U avateam --format=custom --no-owner avateam > "$BACKUP_DIR/avateam.dump"

# 2. Архив файлового хранилища
tar -czf "$BACKUP_DIR/files.tar.gz" -C /var/lib/avateam files

# 3. Контрольные суммы
(cd "$BACKUP_DIR" && sha256sum avateam.dump files.tar.gz > SHA256SUMS)
```

> Храните `.env` (особенно `APP_ENCRYPTION_KEY`) в отдельном защищённом хранилище секретов, а не рядом с незашифрованным дампом.

### Восстановление из бэкапа

```bash
# 1. Пересоздать целевую базу в кодировке UTF8
psql "$DATABASE_URL" -d postgres -c "DROP DATABASE IF EXISTS avateam;"
psql "$DATABASE_URL" -d postgres -c "CREATE DATABASE avateam ENCODING 'UTF8' TEMPLATE template0;"

# 2. Развернуть дамп
pg_restore --dbname="$DATABASE_URL" --no-owner --exit-on-error "$BACKUP_DIR/avateam.dump"

# 3. Восстановить каталог вложений
tar -xzf "$BACKUP_DIR/files.tar.gz" -C /var/lib/avateam
```

Регулярно проверяйте бэкапы тестовым восстановлением во временный контейнер PostgreSQL.

---

## 7. Обновление версии

```bash
# 1. Сначала сделайте свежий бэкап (раздел 6)
# 2. Переключитесь на новый релизный тег и пересоберите образы
git fetch --tags
git checkout v1.x.y
docker compose -f deploy-oss/docker-compose.yml build

# 3. Примените новые SQL-миграции
docker compose -f deploy-oss/docker-compose.yml run --rm api pnpm db:migrate

# 4. Перезапустите сервисы
docker compose -f deploy-oss/docker-compose.yml up -d
```

---

## 8. Переход с Community Edition (CE) на Enterprise Edition (`ee/`)

Community Edition и Enterprise Edition работают на общей схеме PostgreSQL и том же хранилище `FILES_DIR` — **миграция или выгрузка данных не требуется**.

В Enterprise Edition используется **офлайн-проверка криптографической подписи Ed25519** (без обязательных внешних запросов к серверу лицензий):

1. Создайте резервную копию базы и `FILES_DIR` (раздел 6).
2. Переключите сборку / Docker-образ на коммерческий выпуск Enterprise Edition с модулями `ee/`.
3. Передайте подписанный лицензионный ключ через переменную окружения или смонтированный файл:
   ```ini
   AVATEAM_LICENSE_KEY=<подписанный-ed25519-ключ>
   ```
4. Выполните `pnpm db:migrate` и перезапустите сервисы.
5. Модули Enterprise (прямая интеграция 1С:УНФ и 1С:Бухгалтерия, DaData/ЕГРЮЛ, шаблоны DOCX и redline diff, мультиботы, АТС Ростелеком, настраиваемые роли прав, MCP DLP, `avateam_logs` Explorer) станут доступны сразу, с полным сохранением всех данных из CE.
