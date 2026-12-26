#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/.env"
EXAMPLE_FILE="$SCRIPT_DIR/.env.example"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.yml"

log() {
  printf '[avateam-setup] %s\n' "$*"
}

die() {
  printf '[avateam-setup] ERROR: %s\n' "$*" >&2
  exit 1
}

# Check Docker & Compose v2 availability
command -v docker >/dev/null 2>&1 || die "docker is not installed. Install Docker Engine or Docker Desktop first."
docker compose version >/dev/null 2>&1 || die "docker compose v2 plugin is required (docker compose version failed)."

# Generate cryptographically strong random hex strings portably (Linux & macOS)
rand_hex() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import secrets; print(secrets.token_hex($bytes))"
  elif [ -r /dev/urandom ]; then
    od -An -N "$bytes" -tx1 /dev/urandom | tr -d ' \n'
    printf '\n'
  else
    die "Unable to generate random secrets (need openssl, python3, or /dev/urandom)."
  fi
}

# Portable key=value replacement without sed -i GNU/BSD differences
set_env_var() {
  local file="$1" key="$2" value="$3" tmp
  tmp="$(mktemp "${file}.tmp.XXXXXX")"
  awk -v k="$key" -v v="$value" '
    BEGIN { updated = 0 }
    index($0, k "=") == 1 { print k "=" v; updated = 1; next }
    { print }
    END { if (!updated) print k "=" v }
  ' "$file" > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}

get_env_var() {
  local file="$1" key="$2" default_val="${3:-}" val
  val="$(awk -v k="$key" 'index($0, k "=") == 1 { print substr($0, length(k) + 2); exit }' "$file" | tr -d '\r')"
  if [ -n "$val" ]; then
    printf '%s' "$val"
  else
    printf '%s' "$default_val"
  fi
}

CREATED_ENV=0
GENERATED_ADMIN_PASSWORD=""

if [ ! -f "$ENV_FILE" ]; then
  [ -f "$EXAMPLE_FILE" ] || die "Missing template file: $EXAMPLE_FILE"
  log "Creating $ENV_FILE from .env.example with generated secrets..."
  cp "$EXAMPLE_FILE" "$ENV_FILE"
  chmod 600 "$ENV_FILE"

  POSTGRES_PASSWORD="$(rand_hex 24)"
  APP_DB_PASSWORD="$(rand_hex 24)"
  APP_ENCRYPTION_KEY="$(rand_hex 32)"
  INBOUND_WEBHOOK_SECRET="$(rand_hex 32)"
  CALENDAR_OAUTH_SECRET="$(rand_hex 32)"
  GENERATED_ADMIN_PASSWORD="$(rand_hex 12)"

  set_env_var "$ENV_FILE" "POSTGRES_PASSWORD" "$POSTGRES_PASSWORD"
  set_env_var "$ENV_FILE" "APP_DB_PASSWORD" "$APP_DB_PASSWORD"
  set_env_var "$ENV_FILE" "APP_ENCRYPTION_KEY" "$APP_ENCRYPTION_KEY"
  set_env_var "$ENV_FILE" "INBOUND_WEBHOOK_SECRET" "$INBOUND_WEBHOOK_SECRET"
  set_env_var "$ENV_FILE" "CALENDAR_OAUTH_SECRET" "$CALENDAR_OAUTH_SECRET"
  set_env_var "$ENV_FILE" "ADMIN_PASSWORD" "$GENERATED_ADMIN_PASSWORD"

  CREATED_ENV=1
else
  log "Using existing $ENV_FILE (existing secrets preserved)."
fi

APP_PORT="$(get_env_var "$ENV_FILE" "APP_PORT" "8080")"
HEALTH_URL="http://127.0.0.1:${APP_PORT}/api/health"

log "Building and starting AVATEAM stack..."
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" up -d --build

check_health() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null || return 1
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- --timeout=5 "$HEALTH_URL" 2>/dev/null || return 1
  else
    return 2
  fi
}

log "Waiting for $HEALTH_URL ..."
READY=0
for i in $(seq 1 40); do
  if body="$(check_health)"; then
    if printf '%s' "$body" | grep -q '"ok":true'; then
      READY=1
      break
    fi
  else
    rc=$?
    if [ "$rc" -eq 2 ]; then
      log "Neither curl nor wget found; skipping HTTP health poll."
      READY=2
      break
    fi
  fi
  sleep 3
done

printf '\n'
if [ "$READY" -eq 1 ]; then
  log "AVATEAM is up and healthy!"
elif [ "$READY" -eq 2 ]; then
  log "Containers started. Verify health at $HEALTH_URL"
else
  die "Timed out waiting for $HEALTH_URL. Inspect logs with: docker compose -f \"$COMPOSE_FILE\" --env-file \"$ENV_FILE\" logs"
fi

printf '============================================================\n'
printf '  AVATEAM URL:      http://localhost:%s\n' "$APP_PORT"
printf '  Admin login:      admin\n'
if [ "$CREATED_ENV" -eq 1 ]; then
  printf '  Admin password:   %s\n' "$GENERATED_ADMIN_PASSWORD"
  printf '  Env file:         %s (chmod 600)\n' "$ENV_FILE"
  printf '  NOTE: Save these credentials now and change password after login.\n'
else
  printf '  Admin password:   (see ADMIN_PASSWORD in %s)\n' "$ENV_FILE"
fi
printf '============================================================\n'
