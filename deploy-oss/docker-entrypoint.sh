#!/bin/sh
set -eu

# Default image command selects server.js (api/combined) or worker-entry.js (worker)
# based on AVATEAM_PROCESS_ROLE so a single image serves both API and worker roles.
if [ "$#" -eq 0 ] || { [ "$#" -eq 2 ] && [ "$1" = "node" ] && [ "$2" = "apps/api/dist/server.js" ]; }; then
  if [ "${AVATEAM_PROCESS_ROLE:-}" = "worker" ]; then
    exec node apps/api/dist/worker-entry.js
  fi
  exec node apps/api/dist/server.js
fi

exec "$@"
