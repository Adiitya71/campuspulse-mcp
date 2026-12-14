# Deploying the HTTP server

Owner: Member 3. The remote deployment runs **only the MCP server** over Streamable HTTP. The web host is
a local demo tool; point it at a deployed server with `MCP_TRANSPORT=http MCP_URL=https://<host>/mcp`.

> **Verification status:**
> - Verified here: the production start command (`node --import tsx server/src/index.http.ts`) and the
>   seed step. `/healthz` answered `200` and `POST /mcp` without a key answered `401`.
> - **Not verified here:** `docker build` / `docker run`, because the Docker daemon was not running on
>   the build machine.
> - CI builds and probes the image on every push (`.github/workflows/ci.yml`, job `docker`).

## Docker

```bash
docker build -t campuspulse-mcp .
docker volume create campuspulse-data
docker run -d --name campuspulse -p 3001:3001 \
  -e SEED_ON_START=1 \
  -e ALLOWED_HOSTS=localhost,127.0.0.1 \
  -v campuspulse-data:/app/data \
  campuspulse-mcp

curl http://localhost:3001/healthz          # {"status":"ok",...}
```

**First start.** `SEED_ON_START=1` seeds the empty volume and writes the plain API keys once to
`/app/data/.keys.local.json`. To get them out and then remove the file from the volume:

```bash
docker cp campuspulse:/app/data/.keys.local.json ./.keys.local.json   # gitignored
docker exec campuspulse rm /app/data/.keys.local.json
```

On later starts the existing database is kept, because seeding runs only when the DB file is missing.

**Image facts:**
- Two stages on `node:24-bookworm-slim`.
- The runtime stage has production dependencies only, plus the built `ui/dist`.
- Runs as the non-root `node` user.
- Has a `HEALTHCHECK` on `/healthz`.
- `.dockerignore` keeps `.env`, keys, databases, tests and docs out of the image.

## Environment variables

| Variable | Required | Default | Notes |
|---|---|---|---|
| `HTTP_HOST` | | `0.0.0.0` in the image | Bind address |
| `HTTP_PORT` | | `3001` | Render and Fly.io provide `PORT`. Set `HTTP_PORT` to the same value. |
| `ALLOWED_HOSTS` | **yes** | `localhost,127.0.0.1` | The public hostname, e.g. `campuspulse.onrender.com`. Requests with any other `Host` header get 403 (DNS-rebinding protection). |
| `TRUST_PROXY` | behind a proxy | `0` | Set to `1` on Render or Fly.io, so rate limits see the real client IP |
| `DATABASE_PATH` | | `/app/data/campuspulse.db` | Must be on a persistent volume |
| `SEED_ON_START` | first start | `0` | `1` seeds an empty database |
| `CAMPUS_LAT`, `CAMPUS_LON`, `CAMPUS_TIMEZONE` | | Navi Mumbai, `Asia/Kolkata` | Used for weather and business hours |
| `RATE_LIMIT_PER_MINUTE` | | `120` | Per API key, or per IP when no key is sent |
| `CORS_ORIGINS` | | empty (off) | Only needed for browser-based MCP clients |
| `WEATHER_DISABLED` | | `0` | `1` turns off Open-Meteo calls |
| `LOG_LEVEL` | | `info` | JSON lines on stderr |

There are **no secrets** in this list. API keys are stored only as hashes in the database.

## Health endpoint

`GET /healthz` → `200 {"status":"ok","server":{"name":"campuspulse","version":"1.0.0"}}`.

It is public, exempt from rate limits, and answers for **any** `Host` header, because platform probes
and the image `HEALTHCHECK` call it through internal addresses. It runs `SELECT 1` against SQLite and
returns `503 {"status":"unavailable"}` if the database is unusable. It does not call the weather API.
For an end-to-end check, use an MCP `tools/list` call with a key.

## Render (Docker runtime)

1. Create a new **Web Service** from the repository and choose runtime **Docker**.
2. Set the health check path to `/healthz`.
3. Add a **Disk** mounted at `/app/data` (1 GB is plenty). Without a disk the database resets on every
   deploy.
4. Set these environment variables:
   - `HTTP_PORT=10000` (Render's default `PORT`)
   - `ALLOWED_HOSTS=<service>.onrender.com`
   - `TRUST_PROXY=1`
   - `SEED_ON_START=1`
5. After the first deploy, open the **Shell** tab, run `cat /app/data/.keys.local.json`, copy the keys
   somewhere safe, and then run `rm /app/data/.keys.local.json`.
6. Point the MCP endpoint at `https://<service>.onrender.com/mcp` (TLS is terminated by Render).

## Fly.io

```toml
# fly.toml
app = "campuspulse-mcp"
primary_region = "bom"   # Mumbai

[build]

[env]
  HTTP_PORT = "3001"
  ALLOWED_HOSTS = "campuspulse-mcp.fly.dev"
  TRUST_PROXY = "1"
  SEED_ON_START = "1"

[[mounts]]
  source = "campuspulse_data"
  destination = "/app/data"

[http_service]
  internal_port = 3001
  force_https = true

  [[http_service.checks]]
    method = "GET"
    path = "/healthz"
    interval = "30s"
    timeout = "5s"
```

```bash
fly volumes create campuspulse_data --size 1 --region bom
fly deploy
fly ssh console -C "cat /app/data/.keys.local.json"     # copy the keys, then:
fly ssh console -C "rm /app/data/.keys.local.json"
```

Run **one machine only**. SQLite and the in-memory rate limiter are single-node (see
[DECISIONS.md](DECISIONS.md) D6).

## Smoke-testing a deployment

```bash
URL=https://<host>/mcp KEY=cp_live_...
curl -s https://<host>/healthz
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$URL"                       # 401
curl -s "$URL" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'                         # tool list
MCP_TRANSPORT=http MCP_URL="$URL" npm run start:host                          # full demo against it
```

For `MCP_TRANSPORT=http`, the host reads the role keys from `CAMPUSPULSE_KEYS_FILE` (default
`.keys.local.json`). Use the file you copied out of the container.
