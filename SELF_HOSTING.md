# Self-Hosting Guide

> Русская версия: [SELF_HOSTING.ru.md](SELF_HOSTING.ru.md)

This guide covers deploying **AVATEAM (Team ERP) Community Edition** in production with Docker Compose, TLS via Caddy or Nginx, PostgreSQL 16 Row-Level Security (`avateam_app`), encrypted secrets, backups, and optional upgrading to Enterprise Edition (`ee/`).

---

## 1. System Requirements

- **OS:** Linux (`x86_64` or `arm64`) with Docker 24+ and Docker Compose v2 (or Node.js 24 LTS `>=22.23.5`, pnpm `10.33.2`, and PostgreSQL 16 for bare-metal installs).
- **Hardware (small to medium team):** 2–4 vCPU, 4–8 GiB RAM, 20+ GiB SSD storage (plus disk space for `FILES_DIR` attachments and backups).
- **PostgreSQL Encoding:** Database **must** use `UTF8` encoding (for Russian/Unicode full-text search and JSONB indexing).

---

## 2. Generate Required Production Secrets

AVATEAM enforces **fail-closed production startup** (`NODE_ENV=production`): the API refuses to boot if `DATABASE_URL`, `APP_DATABASE_URL`, or `APP_ENCRYPTION_KEY` are missing, and inbound webhooks return `503` without `INBOUND_WEBHOOK_SECRET`.

Generate strong random values on your server:

```bash
# 32-byte hex AES-256-GCM master key (encrypts stored mailbox/integration secrets)
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

# Strong passwords / webhook secret
openssl rand -hex 24   # POSTGRES_PASSWORD (owner role `avateam`)
openssl rand -hex 24   # AVATEAM_APP_PASSWORD (RLS role `avateam_app`)
openssl rand -hex 24   # INBOUND_WEBHOOK_SECRET
openssl rand -hex 24   # CALENDAR_OAUTH_SECRET (if using Google OAuth)
```

Create `.env` from `.env.example` and restrict permissions (`chmod 600 .env`):

```ini
NODE_ENV=production
# For bare-metal installs behind a local reverse proxy, uncomment to bind loopback only (Docker Compose pins 0.0.0.0)
# API_HOST=127.0.0.1
API_PORT=4000
WEB_URL=https://erp.example.com

# Owner role (migrations & pre-auth login lookup)
DATABASE_URL=postgres://avateam:STRONG_OWNER_PASSWORD@db:5432/avateam

# Application runtime role (NOSUPERUSER, NOBYPASSRLS — enforces RLS)
APP_DATABASE_URL=postgres://avateam_app:STRONG_APP_PASSWORD@db:5432/avateam

# Master encryption key (64-char hex)
APP_ENCRYPTION_KEY=<generate-64-hex-chars-placeholder>

# Inbound webhook guard
INBOUND_WEBHOOK_SECRET=REPLACE_WITH_RANDOM_HEX

# Initial owner password for first-time `pnpm db:seed`
ADMIN_PASSWORD=REPLACE_WITH_STRONG_ADMIN_PASSWORD

# Content-addressed SHA-256 file storage
FILES_DIR=/var/lib/avateam/files

# Process role: combined | api | worker
AVATEAM_PROCESS_ROLE=combined
```

---

## 3. Docker Compose Deployment

### Start PostgreSQL, Run Migrations & Boot

The recommended path is `cd deploy-oss && bash setup.sh && docker compose up -d --build` (the `migrate` service automatically runs `wait.mjs`, `migrate.mjs`, `rotate-app-password.mjs`, `seed.mjs`, and `seed-teams.mjs`).

If running steps manually with `deploy-oss/docker-compose.yml`:

```bash
# 1. Start PostgreSQL 16 (UTF-8)
docker compose -f deploy-oss/docker-compose.yml up -d postgres

# 2. Run the one-shot migrate & seed service (idempotent; rotates avateam_app password)
docker compose -f deploy-oss/docker-compose.yml run --rm migrate

# 3. Start the full application stack (API + Web)
docker compose -f deploy-oss/docker-compose.yml up -d --build
```

### Optional: Split API and Background Worker

For higher concurrency or horizontal scaling, run two services from the same image:

- **API service:** `AVATEAM_PROCESS_ROLE=api`, command `node apps/api/dist/server.js`
- **Worker service:** `AVATEAM_PROCESS_ROLE=worker`, command `node apps/api/dist/worker-entry.js` (single replica recommended to keep schedulers lightweight)

### Persistent Volumes to Mount

Always persist these two paths outside ephemeral containers:
1. **PostgreSQL data directory** (`/var/lib/postgresql/data`)
2. **Attachment file store** (`FILES_DIR`, e.g. `/var/lib/avateam/files`)

---

## 4. Rotating the `avateam_app` Role Password

The initial migration creates the non-superuser `NOBYPASSRLS` PostgreSQL role `avateam_app`. In production, **immediately rotate its password** away from any development default:

```bash
# Connect to PostgreSQL as the owner/superuser role
docker compose -f deploy-oss/docker-compose.yml exec postgres \
  psql -U avateam -d avateam -c "ALTER ROLE avateam_app WITH PASSWORD 'YOUR_NEW_STRONG_APP_PASSWORD';"
```

1. Update `APP_DATABASE_URL` in `.env` with the new password.
2. Restart the API and worker containers (`docker compose -f deploy-oss/docker-compose.yml up -d --force-recreate api worker`).
3. Verify startup logs show clean DB connectivity and `GET /api/health` returns `200 OK`.

> **Important:** Rotate `APP_ENCRYPTION_KEY` only with a planned re-encryption migration — changing `APP_ENCRYPTION_KEY` without re-encrypting stored `enc:v1:...` mailbox secrets will make existing saved IMAP/SMTP passwords unreadable.

---

## 5. TLS Reverse Proxy Setup

Bind the AVATEAM HTTP port to `127.0.0.1:4000` (set `API_HOST=127.0.0.1` for bare-metal installs behind a local proxy; the Docker image sets `API_HOST=0.0.0.0` inside the container network and exposes only the reverse proxy) — never expose PostgreSQL `5432` or raw HTTP directly to the internet — and terminate TLS with Caddy or Nginx.

### Option A: Caddy (Automatic HTTPS)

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

### Option B: Nginx (with Let's Encrypt / Certbot)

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

## 6. Backups & Restore

Back up **both** PostgreSQL and `FILES_DIR` together so database attachment metadata and SHA-256 blobs remain consistent.

### Create a Backup

```bash
BACKUP_DIR="/var/backups/avateam/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

# 1. PostgreSQL custom-format dump
docker compose -f deploy-oss/docker-compose.yml exec -T db \
  pg_dump -U avateam --format=custom --no-owner avateam > "$BACKUP_DIR/avateam.dump"

# 2. Content-addressed attachments archive
tar -czf "$BACKUP_DIR/files.tar.gz" -C /var/lib/avateam files

# 3. Record checksums
(cd "$BACKUP_DIR" && sha256sum avateam.dump files.tar.gz > SHA256SUMS)
```

> Store `.env` (especially `APP_ENCRYPTION_KEY`) in a separate secrets vault — never inside the same unencrypted backup directory.

### Restore from Backup

```bash
# 1. Recreate target UTF-8 database and ensure avateam_app role exists
psql "$DATABASE_URL" -d postgres -c "DROP DATABASE IF EXISTS avateam;"
psql "$DATABASE_URL" -d postgres -c "CREATE DATABASE avateam ENCODING 'UTF8' TEMPLATE template0;"

# 2. Restore dump
pg_restore --dbname="$DATABASE_URL" --no-owner --exit-on-error "$BACKUP_DIR/avateam.dump"

# 3. Restore SHA-256 files
tar -xzf "$BACKUP_DIR/files.tar.gz" -C /var/lib/avateam
```

Verify every backup periodically by restoring into a scratch PostgreSQL container and checking row counts and `/api/health`.

---

## 7. Upgrading Versions

```bash
# 1. Always take a fresh backup first (Section 6)
# 2. Pull the new release tag / rebuild images
git fetch --tags
git checkout v1.x.y
docker compose -f deploy-oss/docker-compose.yml build

# 3. Run forward-only SQL migrations
docker compose -f deploy-oss/docker-compose.yml run --rm api pnpm db:migrate

# 4. Restart services with graceful drain
docker compose -f deploy-oss/docker-compose.yml up -d
```

---

## 8. Upgrading from Community Edition (CE) to Enterprise Edition (`ee/`)

AVATEAM Community Edition and Enterprise Edition share the same PostgreSQL database schema and attachment storage — **no data export or re-import is needed**.

Enterprise Edition uses **offline Ed25519 cryptographic license verification** (no outbound license server or phone-home required):

1. Back up your PostgreSQL database and `FILES_DIR` (Section 6).
2. Switch to the commercial Enterprise Edition release artifact / Docker image (which includes the `ee/` extension modules).
3. Provide your signed offline license via environment variable or mounted file:
   ```ini
   AVATEAM_LICENSE_KEY=<signed-ed25519-license-payload>
   ```
4. Run `pnpm db:migrate` to apply any Enterprise module tables and start the upgraded container.
5. Enterprise modules (1C:UNF & 1C:Accounting, DaData/EGRUL, DOCX templates & redline diff, multi-bot channels, Rostelecom PBX, custom permission roles, MCP DLP governance, `avateam_logs` Explorer) unlock immediately with all existing CE records preserved intact.
