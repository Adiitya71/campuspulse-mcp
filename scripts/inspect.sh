#!/usr/bin/env bash
# Launches MCP Inspector against the stdio server.
# Usage: npm run inspect -- [student|organizer|admin]   (default: organizer)
# The API key for that role is read from .keys.local.json (run `npm run seed` first).
set -euo pipefail
cd "$(dirname "$0")/.."
ROLE="${1:-organizer}"
KEY="$(node -e "const k=require('./.keys.local.json').find(x=>x.role===process.argv[1]); if(!k){process.exit(1)}; process.stdout.write(k.api_key)" "$ROLE")" \
  || { echo "No key for role '$ROLE'. Run: npm run seed" >&2; exit 1; }
echo "Starting MCP Inspector as role: $ROLE" >&2
CAMPUSPULSE_API_KEY="$KEY" exec npx -y @modelcontextprotocol/inspector -e CAMPUSPULSE_API_KEY="$KEY" npx tsx server/src/index.stdio.ts
