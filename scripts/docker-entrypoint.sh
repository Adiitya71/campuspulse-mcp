#!/bin/sh
# Seeds the database on first start (when SEED_ON_START=1 and no DB exists), then starts the HTTP server.
# Seeding writes plain API keys ONCE to /app/data/.keys.local.json inside the volume: copy them out
# with `docker cp` or `docker exec ... cat`, then delete that file. Keys are never logged.
set -e
cd /app
if [ "${SEED_ON_START:-0}" = "1" ] && [ ! -f "$DATABASE_PATH" ]; then
  echo "[entrypoint] seeding $DATABASE_PATH" >&2
  CAMPUSPULSE_KEYS_FILE=/app/data/.keys.local.json node --import tsx scripts/seed.ts >&2
fi
exec node --import tsx server/src/index.http.ts
