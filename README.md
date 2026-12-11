# CampusPulse: a weather-aware campus event manager, built as an MCP App

Students miss campus events because information is scattered across notice boards and chat groups.
Organizers double-book venues and schedule outdoor events on rainy days. Registration is manual and
capacity is not enforced.

CampusPulse fixes this with an **MCP server** that any MCP host (Claude Desktop, VS Code, or our own
web host) can use:

- **Students** find and register for events in natural language, or by clicking **Register** in an
  interactive events board rendered inside the chat.
- **Organizers** create events with automatic venue-conflict detection and a weather-aware
  "best slot" suggestion that uses a real forecast (Open-Meteo).
- **Organizers and admins** see registration analytics in a dashboard view.

It demonstrates the full MCP architecture:

- Host, Client and Server.
- 6 tools, 4 resources and 2 prompts.
- 3 `ui://` UI resources rendered in a sandbox.
- Two transports: stdio and Streamable HTTP.
- API-key authentication and role-based access control.
- A live **protocol inspector** that shows every JSON-RPC message during the demo.

```mermaid
flowchart LR
  U((User)) --> H["Web host (host/)<br/>chat + inspector + role switcher"]
  H -- "LLM loop" --> L["Gemini or mock provider"]
  H -- "MCP client, one per role<br/>stdio or Streamable HTTP" --> S["CampusPulse MCP server (server/)"]
  H -- "postMessage via sandbox proxy" --> V["ui:// views (ui/)<br/>events · schedule · dashboard"]
  V -- "tools/call (callServerTool)" --> H
  S --> D[(SQLite)]
  S --> W["Open-Meteo forecast API"]
```

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Plan: [docs/PLAN.md](docs/PLAN.md). How each mark
in the rubric is evidenced: [docs/RUBRIC_MAP.md](docs/RUBRIC_MAP.md).

## Quickstart

You need **Node.js 22 or newer**. Everything installs locally; nothing is installed globally.

```bash
npm install            # local dependencies only
cp .env.example .env   # optional: defaults work out of the box (mock LLM, Navi Mumbai campus)
npm run seed           # creates data/campuspulse.db and writes demo API keys to .keys.local.json (gitignored)
npm run build          # bundles the 3 ui:// views and the host, then type-checks
```

**Start everything with one command:**

```bash
npm run dev:all
```

This command:
- seeds the database if needed;
- builds the bundles if they are missing or out of date;
- starts the MCP server (Streamable HTTP on :3001) and the host (:5173, plus its sandbox on :5174);
- prints the URLs to open.

Open **http://127.0.0.1:5173**, not `localhost`. Ctrl+C stops everything. It refuses to start if a
port is busy, because an old process would keep serving stale code.

Run things individually:

| What | Command | Notes |
|---|---|---|
| Web host (chat, views, inspector) | `npm run start:host` | Open http://127.0.0.1:5173. The default stdio mode spawns one server per role. |
| MCP server over stdio | `CAMPUSPULSE_API_KEY=<key> npm run start:stdio` | Used by Claude Desktop and VS Code. Take a key from `.keys.local.json`. |
| MCP server over Streamable HTTP | `npm run start:http` | `POST http://127.0.0.1:3001/mcp` with `Authorization: Bearer <key>`. `GET /healthz` is public. |
| Host against the HTTP server | `MCP_TRANSPORT=http npm run start:host` | Start `npm run start:http` first. |
| MCP Inspector | `npm run inspect -- organizer` | Also accepts `student` or `admin`. Downloads the Inspector with `npx` the first time. |
| All automated tests | `npm test` | Unit, integration, security and UI-in-jsdom (100 tests). |
| End-to-end smoke | `npm run smoke` | Runs the real servers over stdio and HTTP, plus the host with the mock LLM. |
| Browser e2e | `npm run test:e2e` | Uses headless Chromium. One-time setup: `PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium-headless-shell` |
| Host UI check | `npm run test:ui` | Chromium **and WebKit** at 1280×800, against the MCP server over HTTP. Clicks every option and button; fails on any navigation, console error or failed request, a missing stylesheet, an empty dropdown, a stuck "Connecting…" or a missing events board. Also tests the error banner and the boot banner. One-time setup: `PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium-headless-shell webkit` |
| Diagnose a running host | `npm run diagnose -- http://127.0.0.1:5173` | Prints every request, header, failure and console message in Chromium and WebKit |
| Lint, format, typecheck | `npm run lint`, `npm run format`, `npm run typecheck` | |

**Using Gemini instead of the mock LLM:** set `LLM_PROVIDER=gemini` and `GEMINI_API_KEY=...` in `.env`.
The mock provider is the default, so the demo works without a key or internet access. The mock still
makes real MCP calls: it only replaces the model's decision about which tool to call.

**Connecting Claude Desktop or VS Code:** see [docs/CONNECT_HOSTS.md](docs/CONNECT_HOSTS.md).
**Deploying with Docker:** see [docs/DEPLOY.md](docs/DEPLOY.md).

## Demo users (after `npm run seed`)

| Role | Name | What they see |
|---|---|---|
| student | Aarav Shah (id 4), plus 19 more | 3 tools: search, details, register |
| organizer | Rohan Deshmukh (id 2) | All 6 tools. Analytics cover their own events only. |
| admin | Dr. Meera Kulkarni (id 1) | All 6 tools, all analytics, and the `campus://audit/recent` resource |

The web host's user switcher lists all 23 seeded users, grouped by role. Each user gets their own MCP
connection with their own API key on the host server; keys are never sent to the browser.

## Repository layout

```
server/   MCP server: tools, resources, prompts, auth, SQLite, weather service, stdio + HTTP entry points
ui/       The 3 MCP App views (events board, schedule, dashboard), each bundled to one HTML file
host/     Web host: Express API, LLM loop (Gemini or mock), MCP clients, sandbox proxy, inspector
tests/    vitest: unit, integration, security, and UI (jsdom + a real AppBridge)
scripts/  seed, smoke, browser e2e, UI build, Inspector launcher, test report
docs/     Plan, architecture, security, testing, viva, presentation, team, rubric map
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `No such table` or empty results | Run `npm run seed`. |
| Host says a key is missing for a role | `.keys.local.json` is missing. Run `npm run seed`. |
| Views show "UI bundle not built" | Run `npm run build:ui`. |
| `Invalid API key` when starting stdio | `CAMPUSPULSE_API_KEY` must be a full `cp_live_…` key from `.keys.local.json`. Re-seeding replaces all keys. |
| HTTP returns 403 `Invalid Host` | Add your hostname to `ALLOWED_HOSTS`. This is DNS-rebinding protection. |
| HTTP returns 429 | Rate limit reached (`RATE_LIMIT_PER_MINUTE`, default 120). |
| Weather shows "unavailable" | No internet access, or Open-Meteo is down. Tools still work (graceful degradation). For offline demos set `WEATHER_DISABLED=1`. |
| `better-sqlite3` fails to load after a Node upgrade | Run `npm rebuild better-sqlite3`. |
| Page unstyled, stuck on "Connecting…", or Safari opens `https://localhost…` | Open **http://127.0.0.1:5173**. Safari can keep an HSTS entry for `localhost` (often left by another local https dev server), which forces https there; it never applies to IP addresses. If it persists, stop any old host process (`npm run dev:all` checks the ports) and reload. The page shows a red banner explaining this if its files fail to load. See DECISIONS.md D21. |
| Port 5173, 5174 or 3001 already in use | Set `HOST_PORT`, `SANDBOX_PORT` or `HTTP_PORT` in `.env`. |
