#!/bin/bash
# Установка виджетов AVATEAM на Mac одной командой:
#   curl -fsSL https://erp.example.com/widgets/install.sh | TEAMERP_URL=https://erp.example.com bash
#
# Скачивает приложение, снимает карантин Gatekeeper (приложение подписано
# ad-hoc, без сертификата разработчика Apple), кладёт в /Applications и
# запускает. Обновление — та же команда поверх.
set -euo pipefail

BASE="${TEAMERP_URL:-${AVATEAM_URL:-https://erp.example.com}}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Скачиваем виджеты AVATEAM…"
curl -fsSL "$BASE/widgets/AvateamWidgets.zip" -o "$TMP/widgets.zip"
ditto -x -k "$TMP/widgets.zip" "$TMP"

pkill -x AvateamWidgets 2>/dev/null || true
rm -rf /Applications/AvateamWidgets.app
mv "$TMP/AvateamWidgets.app" /Applications/
xattr -dr com.apple.quarantine /Applications/AvateamWidgets.app 2>/dev/null || true

open /Applications/AvateamWidgets.app
echo "Готово: виджеты установлены и запущены."
echo "Войдите со своим логином AVATEAM в появившемся окне."
