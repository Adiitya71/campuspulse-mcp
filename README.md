# CampusPulse

**A weather-aware campus event manager, built as an MCP App.**

CampusPulse lets students, organizers and admins find, create and register for campus events through any MCP host (Claude Desktop, VS Code, or the bundled web host with a protocol inspector). An MCP server exposes 13 role-checked tools backed by SQLite and the Open-Meteo forecast. Three sandboxed `ui://` views render the results, and every event card carries a weather chip (forecast, "Indoor", or "Forecast not available"). A web portal and admin console sit alongside the chat.

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.7-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/Model%20Context%20Protocol-server%20%2B%20apps-6E56CF)
![Tests](https://img.shields.io/badge/tests-263%20passing-success)
![Lighthouse](https://img.shields.io/badge/Lighthouse-100-brightgreen?logo=lighthouse&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

<p>
  <a href="#features">Features</a> ·
  <a href="#the-interface">Screenshots</a> ·
  <a href="#tech-stack">Tech stack</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#demo-users-after-npm-run-seed">Demo users</a> ·
  <a href="#repository-layout">Layout</a> ·
  <a href="#troubleshooting">Troubleshooting</a>
</p>

## Features

Students miss campus events because information is scattered across notice boards and chat groups.
Organizers double-book venues and schedule outdoor events on rainy days. Registration is manual and
capacity is not enforced.

CampusPulse fixes this with an **MCP server** that any MCP host (Claude Desktop, VS Code, or our own
web host) can use:

- **Students** find, register for and cancel events in natural language, or by clicking **Register**
  in an interactive events board rendered inside the chat.
- **Organizers** create events with automatic venue-conflict detection and a weather-aware
  "best slot" suggestion that uses a real forecast (Open-Meteo).
- **Organizers and admins** see registration analytics in a dashboard view.

**Version 2 adds a real product around the MCP server** (milestones M1 to M6, see [docs/DEMO.md](docs/DEMO.md)):

- Accounts with email OTP, optional phone verification, admin two-factor, lockout and sessions ([docs/AUTH.md](docs/AUTH.md)).
- A **user portal** (`/app`) and an **admin console** (`/admin`) with route guards, an organizer approval flow and an audit log.
- **Waitlist with automatic promotion**, signed **QR tickets** with an organizer **check-in** screen, **live updates** (server-sent events), a notification centre with preferences and quiet hours, weather alerts, recommendations with reasons, and calendar export (.ics and a private subscribe feed).
- Chat can do all of it (`create_event`, `update_event`, `cancel_event`, waitlist, check-in), with a safe tool-calling loop (timeouts, step and repeat limits).
- Reliability and operations: idempotency keys, optimistic locking, a persistent email/SMS outbox with retry, JSON logs with request ids, Prometheus `/metrics`, health checks, data export and account deletion.
- Full REST reference in [docs/API.md](docs/API.md).

It demonstrates the full MCP architecture:

- Host, Client and Server.
- 13 tools (students see 7), 4 resources and 2 prompts.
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

## The interface

A calm, fast, spacious host UI (think Linear meets Vercel): a collapsible rail on the left, one centred
chat column, and a resizable **protocol inspector** dock on the right. Every screenshot below is generated
by `npm run screenshots` from the real running stack (mock LLM, seeded data).

![Chat with the events board, light theme](docs/screenshots/chat-chromium-1440-light.png)
![Chat with the events board, dark theme](docs/screenshots/chat-chromium-1440-dark.png)

| Analytics (organizer) | Event detail (admin sees attendees) |
|---|---|
| ![Analytics view](docs/screenshots/analytics-chromium-1440-light.png) | ![Event detail view](docs/screenshots/event-detail-chromium-1440-dark.png) |

| Command palette (⌘K) | Welcome |
|---|---|
| ![Command palette](docs/screenshots/palette-chromium-1440-light.png) | ![Welcome screen](docs/screenshots/welcome-chromium-1440-dark.png) |

| Phone, light (WebKit) | Phone, dark (WebKit) | Tablet, dark (WebKit) |
|---|---|---|
| ![390 light](docs/screenshots/chat-webkit-390-light.png) | ![390 dark](docs/screenshots/chat-webkit-390-dark.png) | ![1024 dark](docs/screenshots/chat-webkit-1024-dark.png) |

- **Chat:** streaming replies, collapsible tool-step rows with highlighted JSON, `ui://` views inline as
  sandboxed cards (full screen, retry on error), slash commands `/events`, `/register`, `/analytics`, `/weather`.
- **Keyboard:** `⌘K` / `Ctrl K` command palette (tools, prompts, users, theme, panels), `/` focus the message
  box, `i` inspector, `t` theme, `[` rail, `n` new conversation, `?` shortcuts, `Esc` closes things.
  Everything, including registering for an event, works without a mouse.
- **Themes:** light, dark or follow the system, persisted. The views follow live through the MCP Apps
  style variables the host sends. All colours, type, spacing, radii, shadows and motion come from one file,
  [ui/src/styles/tokens.css](ui/src/styles/tokens.css) (OKLCH, one indigo→violet accent).
- **Quality gates:** each view is under 60 kB gzipped (the build fails otherwise), the host JS is about
  67 kB gzipped, and `npm run test:lighthouse` requires Lighthouse ≥ 95 for performance, accessibility and
  best practices, on desktop and mobile, light and dark (currently 100 in all four), and `test:ui` runs axe (WCAG AA) inside the views. Respects `prefers-reduced-motion`.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Plan: [docs/PLAN.md](docs/PLAN.md). How each mark
in the rubric is evidenced: [docs/RUBRIC_MAP.md](docs/RUBRIC_MAP.md).

## Tech stack

| Layer | Technology |
|---|---|
| MCP server | TypeScript, `@modelcontextprotocol/server`, stdio + Streamable HTTP (Express 5), Zod schemas |
| Data | SQLite via `better-sqlite3` |
| Weather | [Open-Meteo](https://open-meteo.com) forecast API (no key needed) |
| UI views | MCP Apps (`@modelcontextprotocol/ext-apps`), Vite, vanilla TypeScript, OKLCH design tokens |
| Host | Express, Gemini (`@google/genai`) or a built-in mock LLM, sandboxed iframe proxy |
| Security | API keys + role-based access, Helmet/CSP, CORS & Host validation, rate limiting, audit log |
| Testing | Vitest, jsdom, Playwright (Chromium + WebKit), axe, Lighthouse |
| Ops | Docker, GitHub Actions CI |

## Quickstart

You need **Node.js 24.7 or newer** (password hashing uses the built-in `crypto.argon2`). Everything installs locally; nothing is installed globally.

```bash
npm install            # local dependencies only
npm run demo -- --fresh   # seeds fresh demo data, builds, starts everything, prints the demo logins
# (or the step-by-step setup below)
cp .env.example .env   # optional: defaults work out of the box (mock LLM, Navi Mumbai campus)
npm run seed           # creates data/campuspulse.db and writes demo API keys to .keys.local.json (gitignored)
npm run build          # bundles the 3 ui:// views and the host, then type-checks
```

**Start everything with one command:**

```bash
npm run dev:all     # or: npm run demo   (same, and prints demo logins; see docs/DEMO.md)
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
| All automated tests | `npm test` | Unit, integration, security and UI-in-jsdom (263 passing, 1 skipped, across 18 files). |
| End-to-end smoke | `npm run smoke` | Runs the real servers over stdio and HTTP, plus the host with the mock LLM. |
| Browser e2e | `npm run test:e2e` | Uses headless Chromium. One-time setup: `PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium-headless-shell` |
| Host UI check | `npm run test:ui` | Chromium **and WebKit**, against the MCP server over HTTP (49 checks, including axe accessibility inside the sandboxed views and a CSP-issues check): tokens and fonts, ⌘K palette, role switch changes the tools, composer keys, **keyboard-only registration**, views render (never "could not render"), full screen, inspector tabs, theme persistence, all 23 users, phone layout, and the error states (MCP down, blocked script, sandbox headers). Fails on any navigation, console error or failed request. One-time setup: `PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium-headless-shell webkit` |
| Screenshots | `npm run screenshots` | Chromium and WebKit × 1440×900, 1024×768, 390×844 × light and dark, plus extra scenes, into `docs/screenshots/` |
| Lighthouse | `npm run test:lighthouse` | Needs the stack running (`npm run dev:all`) and Chrome. Fails below 95 in any category, desktop or mobile, light or dark |
| Diagnose a running host | `npm run diagnose -- http://127.0.0.1:5173` | Prints every request, header, failure and console message in Chromium and WebKit |
| Portal and admin journeys | `npm run test:portal` | Chromium and WebKit: landing, sign-in, browse, register, waitlist and live promotion, tickets (QR), settings, organizer create and check-in screen, admin console (2FA, approve, suspend, audit). |
| Load test | `npm run test:load` | 200 students race for the last 10 seats over real HTTP: exactly 10 win, seats never go below zero, waitlist places are unique, 10 simultaneous cancellations refill exactly 10 seats; autocannon read throughput. |
| Demo | `npm run demo` | Starts everything and prints demo logins and URLs. `npm run demo -- --fresh` re-seeds first. |
| Lint, format, typecheck | `npm run lint`, `npm run format`, `npm run typecheck` | |

**Using Gemini instead of the mock LLM:** set `LLM_PROVIDER=gemini` and `GEMINI_API_KEY=...` in `.env`.
The mock provider is the default, so the demo works without a key or internet access. The mock still
makes real MCP calls: it only replaces the model's decision about which tool to call.

**Connecting Claude Desktop or VS Code:** see [docs/CONNECT_HOSTS.md](docs/CONNECT_HOSTS.md).
**Deploying with Docker:** see [docs/DEPLOY.md](docs/DEPLOY.md).

## Demo users (after `npm run seed`)

| Role | Name | What they see |
|---|---|---|
| student | Aarav Shah (id 4), plus 19 more | 7 tools: search, details, register, cancel, my registrations, join and leave the waitlist |
| organizer | Rohan Deshmukh (id 2) | All 13 tools, including create, edit and cancel event and check-in. Analytics cover their own events only; sees attendees of their own events. |
| admin | Dr. Meera Kulkarni (id 1) | All 13 tools, all analytics, all attendees, and the `campus://audit/recent` resource |

The web host's user switcher lists all 23 seeded users, grouped by role. Each user gets their own MCP
connection with their own API key on the host server; keys are never sent to the browser.

Passwords are random and generated per machine: `npm run demo -- --fresh` prints the logins, and they are also in `.keys.local.json` (gitignored). Open http://127.0.0.1:5173/login. The admin sets up two-factor on first login. No real credentials are stored in this repository.

## Tools (13)

| Role | Tools |
|---|---|
| student (7) | `search_events`, `get_event_details`, `register_for_event`, `cancel_registration`, `my_registrations`, `join_waitlist`, `leave_waitlist` |
| organizer and admin (adds 6) | `create_event`, `update_event`, `cancel_event`, `suggest_best_slot`, `event_analytics`, `check_in` |

## Known limitations

- No OAuth on `/mcp` yet: the MCP endpoint uses API keys (Bearer), not OAuth.
- Live updates are single-process: the event bus is in memory, so running several server processes would not share notifications.
- Docker and real SMTP/SMS delivery are untested here: the image is built in CI only, and email/SMS use capture providers in tests.
- Weather needs internet access to Open-Meteo; without it cards show "Forecast not available". Forecasts cover 16 days.

## Repository layout

```
server/   MCP server: tools, resources, prompts, auth, SQLite, weather service, stdio + HTTP entry points
ui/       The 3 MCP App views (events board + detail, schedule, analytics), one HTML file each, plus the shared design tokens and mini-kit
host/     Web host: Express API, LLM loop (Gemini or mock), MCP clients, sandbox proxy, inspector
tests/    vitest: unit, integration, security, and UI (jsdom + a real AppBridge)
scripts/  seed, smoke, browser e2e, UI tests, screenshots, Lighthouse gate, UI build, Inspector launcher, test report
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

## Documentation

| Doc | What's inside |
|---|---|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, data flow, protocol details |
| [SECURITY.md](docs/SECURITY.md) | Threat model, auth, RBAC, hardening |
| [TESTING.md](docs/TESTING.md) | Test plan, cases and bug log |
| [DEPLOY.md](docs/DEPLOY.md) | Docker and hosting |
| [CONNECT_HOSTS.md](docs/CONNECT_HOSTS.md) | Using the server from Claude Desktop / VS Code |
| [DECISIONS.md](docs/DECISIONS.md) | Design decisions and trade-offs |

## Contributing

Issues and pull requests are welcome. Before opening a PR, run:

```bash
npm run lint && npm run build && npm test && npm run smoke
```

See [docs/TEAM.md](docs/TEAM.md) for branch and commit conventions.

## License

[MIT](LICENSE)
