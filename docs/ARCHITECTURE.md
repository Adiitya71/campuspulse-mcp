# Architecture

## Host, client and server

MCP has three roles:

- **Host:** the application the user talks to. It owns the LLM, decides which tools the model may call,
  and renders UI.
- **Client:** lives inside the host. There is one client per server connection. It speaks JSON-RPC 2.0
  to a server over a transport.
- **Server:** exposes tools, resources and prompts. It does not know which LLM is in use.

```mermaid
flowchart TB
  subgraph Browser["Browser (http://127.0.0.1:5173)"]
    Chat["Chat UI + role switcher<br/>host/public/index.html"]
    Insp["Inspector panel<br/>(SSE from /api/inspector)"]
    subgraph Proxy["Sandbox proxy iframe: other origin 127.0.0.1:5174<br/>host/public/sandbox.html"]
      View["ui:// view, inner iframe<br/>srcdoc + sandbox=allow-scripts<br/>(opaque origin)"]
    end
    Bridge["AppBridge<br/>host/src/bridge/web.ts"]
  end

  subgraph HostSrv["Host server (Node, host/src/server.ts)"]
    Agent["LLM loop<br/>host/src/agent.ts"]
    LLM["LlmProvider<br/>gemini.ts / mock.ts"]
    Conns["McpConnections: one MCP Client per role<br/>host/src/mcpClient.ts"]
  end

  subgraph Server["CampusPulse MCP server (server/src)"]
    Factory["createServer(deps, principal)<br/>role-filtered lists"]
    Tools["13 tools"]
    Res["4 resources + 3 ui:// resources"]
    Prompts["2 prompts"]
    Auth["API key → Principal → POLICY"]
    Weather["WeatherService<br/>timeout, retry, cache"]
  end

  DB[(SQLite)]
  OM["Open-Meteo API"]
  Gem["Gemini API"]

  Chat -- "/api/chat" --> Agent
  Agent --> LLM
  LLM -. "optional" .-> Gem
  Agent --> Conns
  Conns -- "stdio (spawned process) or<br/>Streamable HTTP + Bearer key" --> Factory
  Factory --> Auth
  Factory --> Tools & Res & Prompts
  Tools --> DB
  Tools --> Weather --> OM
  Chat --> Bridge
  Bridge <-- "postMessage JSON-RPC" --> Proxy
  Bridge -- "/api/tool-call (view's callServerTool)" --> Conns
  Conns -- "every message" --> Insp
```

Key facts:

- **One MCP server instance per caller.** `createServer(deps, principal)` builds a fresh `McpServer`
  for the authenticated principal. This applies to each stdio process and to each HTTP request
  (stateless mode).
- **Role-based visibility.** All tools are registered. A list middleware (`server.server.use`) then
  removes what the role may not use. Every handler also re-checks the policy before validating input.
  See [`createServer.ts:55`](../server/src/createServer.ts#L55) and
  [`defineTool.ts:48`](../server/src/tools/defineTool.ts#L48).
- **Tools link to views.** A tool links to its view through `_meta.ui.resourceUri`. `registerAppTool`
  also writes the legacy `_meta["ui/resourceUri"]` key. The host reads the link, fetches the `ui://`
  resource (`text/html;profile=mcp-app`) and renders it in the sandbox.
- **The browser never holds an API key.** Calls that a view makes go to the host server
  (`/api/tool-call`). The host server then uses the MCP client for the current role.

## One full flow (sequence)

A student says *"Register me for the garba night"*, then clicks **Register** on a second event in the
board.

```mermaid
sequenceDiagram
  autonumber
  actor U as Student
  participant B as Browser (chat + AppBridge)
  participant H as Host server (agent.ts)
  participant L as LLM (Gemini or mock)
  participant C as MCP Client (student key)
  participant S as MCP Server
  participant DB as SQLite
  participant W as Open-Meteo
  participant V as ui://campuspulse/events.html (sandboxed)

  U->>B: "Register me for the garba night"
  B->>H: POST /api/chat
  H->>C: tools/list (cached per connection)
  C->>S: tools/list
  S-->>C: 5 tools (list filtered for role=student)
  H->>L: prompt + tool declarations
  L-->>H: functionCall search_events{query:"garba"}
  H->>C: tools/call search_events
  C->>S: JSON-RPC tools/call
  Note over S: 1. auth: key hash → Principal(student)<br/>2. POLICY check<br/>3. zod validation<br/>4. audit log
  S->>DB: parameterized SELECT
  S->>W: forecast (cached 10 min, 5 s timeout, 1 retry)
  S-->>C: content + structuredContent + _meta.ui.resourceUri
  H->>L: tool result
  L-->>H: functionCall register_for_event{event_id:9}
  H->>C: tools/call register_for_event
  C->>S: tools/call
  S->>DB: BEGIN IMMEDIATE, capacity + duplicate check, INSERT
  S-->>C: {status:"registered", seats_left}
  H-->>B: reply + steps + ui resource links
  B->>H: POST /api/ui {uri: ui://campuspulse/events.html}
  H->>C: resources/read
  B->>V: sandbox-resource-ready {html, csp} (via proxy)
  B->>V: ui/notifications/tool-input + tool-result
  V-->>U: Events board with seats and weather
  U->>V: clicks Register on another event
  V->>B: tools/call register_for_event (App.callServerTool)
  B->>H: POST /api/tool-call
  H->>C: tools/call
  C->>S: tools/call (same auth, policy, validation, audit path)
  S-->>V: result → card shows "Registered"
```

## Transports: stdio vs Streamable HTTP

| | stdio | Streamable HTTP |
|---|---|---|
| How it works | The host spawns the server as a child process. JSON-RPC travels as newline-delimited messages on stdin and stdout. | The client `POST`s JSON-RPC to `/mcp`. Responses come back as JSON or SSE. |
| Entry point | [`server/src/index.stdio.ts`](../server/src/index.stdio.ts) | [`server/src/index.http.ts`](../server/src/index.http.ts), [`http/app.ts`](../server/src/http/app.ts) |
| Identity | `CAMPUSPULSE_API_KEY` env var, checked once at startup. One process serves one user. | `Authorization: Bearer <key>` on every request. Many users per process. |
| State | One long-lived session | **Stateless**: a fresh server per request, no session id. Scales horizontally behind a load balancer. |
| Network exposure | None (local only) | Needs Host/Origin validation, CORS, rate limits, a body size limit and helmet |
| Logging | **stderr only**, because stdout carries the protocol | stderr (JSON lines) |
| Where we use it | Claude Desktop, VS Code, MCP Inspector, and the web host's default mode | Remote deployment (Docker or Render), `MCP_TRANSPORT=http` in the web host, and clients on other machines |
| Why | Simplest and most secure for a single local user: there is no port to attack | Needed for a shared, deployed server that serves many students |

## MCP capabilities in use

| Capability | Where |
|---|---|
| `tools` (with `outputSchema` and `structuredContent`) | `server/src/tools/*.ts` |
| `resources` + `resources/templates` | [`dataResources.ts`](../server/src/resources/dataResources.ts) |
| `prompts` (with arguments) | [`prompts.ts`](../server/src/prompts/prompts.ts) |
| MCP Apps extension (`io.modelcontextprotocol/ui`) | [`uiResources.ts`](../server/src/resources/uiResources.ts), `registerAppTool` in [`defineTool.ts`](../server/src/tools/defineTool.ts) |

Capability negotiation happens in `initialize`. The server advertises `tools`, `resources` and
`prompts`. The client and the AppBridge exchange host capabilities, including tool-call proxying and
open-link support, during the view's own `ui/initialize`.

## Source map

```
server/src/
  index.stdio.ts, index.http.ts   transports
  createServer.ts                 registers everything, installs role-visibility middleware
  bootstrap.ts, config.ts         wiring + env parsing (zod)
  auth/                           apiKeys (hash, constant-time compare), principal, policy (RBAC), httpAuth
  tools/                          one file per tool + defineTool (auth → validate → audit → errors)
  resources/, prompts/            data resources, ui:// resources, prompts
  services/                       weather (Open-Meteo), scheduling (pure conflict + ranking logic)
  db/                             schema, connection, repos (parameterized SQL), seed data
  lib/                            errors, audit, logger, text sanitizing, time zones
ui/src/styles/tokens.css         design tokens: the single source of truth (OKLCH colours, type, space, radius, shadow, motion)
ui/src/shared/                    App wiring, safe DOM builder, kit.css/kit.ts (buttons, chips, meters, toasts, states)
ui/src/                           events (board + detail) / schedule / dashboard (analytics): vanilla TS, pure SVG
host/src/                         server.ts (API + sandbox origin, gzip), compress.ts, agent.ts, llm/, mcpClient.ts
host/src/bridge/                  browser app: web.ts (entry), chat, composer, palette, inspector, views (AppBridge),
                                  theme, toast, dom (+ lucide icons), state
host/src/styles/                  fonts.css (self-hosted Inter + JetBrains Mono), app.css (layout, uses only tokens)
```

### Host UI

- **One theme source.** `tokens.css` uses `light-dark()`; `[data-theme]` picks the scheme (system, light or
  dark, persisted) and `[data-scheme]` mirrors the effective one. The host resolves the tokens to real
  colours and sends them to each sandboxed view as MCP Apps `styles.variables` (`setHostContext`), so
  views follow theme changes live without sharing a stylesheet across origins.
- **Layout.** 64px rail (expands to 240px), one 760px chat column, a 360px resizable inspector dock
  (Requests / Bridge / Notifications). Under 768px the rail becomes bottom tabs and the dock a bottom sheet.
- **Bundles.** The host is one ES module (about 67 kB gzipped) plus one stylesheet; each view is a single
  HTML file under 60 kB gzipped (`scripts/build-ui.ts` fails the build otherwise).

## Route map (v2 / M3)

```mermaid
flowchart LR
  subgraph Host["Host :5173 (static pages, no secrets)"]
    L["/ landing (public)"]
    A["/login /signup /profile (account pages)"]
    P["/app/* portal: Browse, My events, Tickets, Notifications, organizer pages"]
    C["/app/chat (MCP chat host)"]
    D["/admin/* console: dashboard, users, requests, events, audit, health, settings"]
  end
  subgraph Server["MCP server :3001"]
    AU["/auth/* accounts, sessions, 2FA"]
    API["/api/* portal + admin REST (bearer token)"]
    MCP["/mcp tools (API key or access token)"]
  end
  L --> A
  A -->|"login: student/organizer"| P
  A -->|"login: admin + 2FA"| D
  P --> API
  D -->|"requireAdmin: role admin AND 2FA"| API
  C --> MCP
  A --> AU
  P --> AU
  D --> AU
```

Guards live in two places. The browser redirects anonymous visitors to `/login?next=…` and shows a 403 screen
to non-admins on `/admin`; the server repeats the check on every `/api` call (`bearer` → `requireRole` /
`requireAdmin`), so the browser guard is only a convenience. `/app/*` and `/admin/*` are single-page apps
(`host/src/pages/`) that share a toolkit (`kit.ts`), a shell/router (`shell.ts`) and the design tokens; the admin
layout adds the `theme-admin` accent and a dark side menu.

### Server layout added in M3

| File | Role |
| --- | --- |
| `server/src/portal/router.ts` | mounts `/api`: no-store, rate limit, `bearer`, then admin, portal, organizer routes |
| `portal/guards.ts` | `bearer`, `requireRole`, `requireAdmin` (+ `admin_access_denied` audit) |
| `portal/portalRoutes.ts` | browse, register/cancel, my registrations, notifications, organizer request |
| `portal/organizerRoutes.ts` | create/edit/cancel events, slot suggestions, attendees (+CSV), analytics |
| `portal/adminRoutes.ts`, `adminUsers.ts`, `adminData.ts` | the console API: users, requests, events, registrations, venues, audit, health, settings |
| `portal/eventsService.ts` | create/edit/cancel written once, used by the `create_event` tool, the form and the admin console |
| `portal/notifier.ts`, `roleRequests.ts`, `settings.ts` | notifications (+ email), organizer approval flow, runtime settings |
| `db/migrations/002_portal.sql` | `notifications`, `role_requests`, `settings`, `events.cancelled_at` |

## Version 2 components (M3 to M6)

```mermaid
flowchart TB
  subgraph Browser
    Portal["Portal / Admin pages"]
    Chat["Chat host + agent loop (limits, timeouts)"]
    Views["ui:// views (sandboxed iframes)"]
  end
  subgraph Server["Express :3001"]
    Auth["/auth accounts"]
    Api["/api REST (bearer)"]
    Mcp["/mcp tools (RBAC filtered)"]
    Ops["/healthz /readyz /metrics /calendar"]
  end
  subgraph Services["services (written once)"]
    Events["eventsService (create/update/cancel, versioned)"]
    Wait["waitlist (promote in the cancel transaction)"]
    Tick["tickets (HMAC) + check-in"]
    Notif["notifier -> outbox (retry, quiet hours)"]
    Bus["LiveBus (SSE)"]
    Jobs["jobs: outbox, reminders, weather alerts, purge"]
  end
  DB[("SQLite: 21 tables + migrations, WAL")]
  Portal --> Auth & Api
  Portal -. SSE .-> Api
  Chat --> Mcp
  Chat --> Views
  Api & Mcp --> Events & Wait & Tick
  Events & Wait --> Notif --> Bus
  Events & Wait & Tick & Notif & Jobs --> DB
```

| Service (`server/src/services/`) | Role |
| --- | --- |
| `waitlist.ts` | join, leave, position, promotion inside the cancel/capacity transaction (`BEGIN IMMEDIATE`) |
| `tickets.ts` | `v1.<payload>.<hmac>` tokens, QR SVG, check-in with a primary key against double scans |
| `outbox.ts` | queued email/SMS, back-off 30 s doubling to 1 h, 6 attempts, then `dead` |
| `bus.ts` | in-process publish/subscribe behind `/api/stream`; each subscriber only gets what they may see |
| `recommendations.ts`, `calendar.ts`, `weatherAlerts.ts`, `privacy.ts`, `jobs.ts` | suggestions with reasons, .ics and feed, once-a-day alerts, export/delete/purge, schedulers |

Other M5/M6 files: `db/migrations/003_m5.sql`, `portal/liveRoutes.ts`, `lib/metrics.ts`, `lib/logger.ts` (PII masking),
`tests/security/attacks.test.ts`, `scripts/load-test.ts`, `scripts/dev-all.ts` (`--demo`, `--fresh`).

Routes added after M3: waitlist, ticket, preferences, recommendations, calendar, export/delete and `/stream`
under `/api` (members); check-in under `/api/events/:id/check-in` (organizers); `/metrics` under `/api/admin`;
`/readyz`, `/metrics` and `/calendar/:token.ics` at the root. The full table is in [API.md](API.md).
