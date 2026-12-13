# Presentation and demo

## 10-slide outline (about 8 minutes, plus a 5-minute demo)

| # | Slide | Speaker | Speaker notes |
|---|---|---|---|
| 1 | **CampusPulse**: weather-aware campus events as an MCP App | M1 | One line: "Find, register for and schedule campus events by chatting, with real weather." |
| 2 | The problem | M1 | Scattered notices, double-booked venues, rained-out outdoor events, no capacity control |
| 3 | Why MCP | M4 | One server works with any host (Claude, VS Code, ours). Tools, resources, prompts and UI are all standard. |
| 4 | Architecture: host, client, server | M4 | Use the diagram from ARCHITECTURE.md. Point at the transports: stdio locally, HTTP when deployed. |
| 5 | The server: 13 tools, 4 resources, 2 prompts | M1 | Mention conflict detection, the rain-penalized slot ranking, and SQLite transactions |
| 6 | MCP Apps: `ui://` views | M2 | Three views; `_meta.ui.resourceUri`; a double-iframe sandbox; `callServerTool` from the Register button |
| 7 | Security | M3 | API keys stored as hashes, 3-layer RBAC, authorize-before-validate, HTTP hardening, prompt-injection defenses |
| 8 | LLM loop and inspector | M4 | Gemini or the mock; the inspector shows every JSON-RPC message |
| 9 | Testing | M4 | 101 tests, a 21-check smoke run, 9-step browser e2e, a bug log of 10 real bugs |
| 10 | Results and next steps | M3 | Rubric map; OAuth, waitlists, deployment |

## 5-minute live demo script

**Setup** (before the talk): `npm run dev:all` (seeds, builds and starts everything), then open
http://127.0.0.1:5173 with the inspector open. Use the mock LLM unless a Gemini key has been tested.

| Time | Who | Click or type | Expected result | Say |
|---|---|---|---|---|
| 0:00 | M4 | Role: **student**, then click "Find tech events" | Chat reply plus the events board view; the inspector shows `tools/list` (5 tools) and `tools/call search_events` | "The student only sees 3 tools; the list is filtered server-side." |
| 0:45 | M2 | Click **Register** on any card in the board | The card shows "Registered", and seats drop by one. The inspector shows a bridge `tools/call register_for_event`. | "This call came from inside the sandboxed view, through the host, with the student's key." |
| 1:30 | M1 | Type "Tell me about event #13" | Cricket Tournament with its forecast (outdoor venue) | "Live Open-Meteo, cached and validated." |
| 2:00 | M3 | Type "Show registration analytics" as the student | A polite refusal: the tool isn't available to the role | "Even if the model tried, the server returns FORBIDDEN." |
| 2:30 | M1 | Role: **organizer**, then click "Best slot for a 2h event at the Central Lawn" | The schedule view with ranked slots; rainy days score lower | "Score = 100 − 0.6 × rain%; outdoor venues are penalized." |
| 3:30 | M2 | Click "Show registration analytics" | The dashboard bar chart (own events only); toggle the table | "Organizers see their own events; admins see all." |
| 4:15 | M3 | Toggle the theme, then point at the inspector's JSON-RPC log | Views re-theme via host context | "Every message is real JSON-RPC 2.0." |
| 4:45 | all | Return to slide 10 | | |

**Fallbacks**
- **No internet:** start with `WEATHER_DISABLED=1 npm run start:host`. Weather shows "unavailable" and
  everything else works. Say: "graceful degradation".
- **Gemini fails:** keep `LLM_PROVIDER=mock` (the default). The MCP traffic is identical.
- **The host fails to start:** run `npm run smoke` live (21 checks, about 20 s), then show
  `docs/screenshots/*.png`.
- **The laptop fails:** present screenshots from `docs/screenshots/` and TEST_RESULTS.md.

## One-page cheat sheet

```
Host (host/)  ── LLM loop (agent.ts, MAX_STEPS=6) ── Gemini | Mock
   │  one MCP Client per role (mcpClient.ts), InspectingTransport → SSE inspector
   ├─ stdio: spawn server, key in env, logs on stderr
   └─ HTTP: POST /mcp, Bearer key, stateless; /healthz public
Server (server/src)
   createServer(deps, principal) → list filter middleware (POLICY)
   tool call: policy (before validation) → zod → run → audit → toToolError
   tools: search_events, get_event_details, register_for_event, cancel_registration, my_registrations | create_event, suggest_best_slot, event_analytics
   resources: campus://venues, campus://events/{id}, campus://policies/event-rules, campus://audit/recent (admin)
   prompts: plan_event, weekly_digest      ui://campuspulse/{events,schedule,dashboard}.html
   weather: Open-Meteo, 5s timeout, 1 retry, 10-min cache, zod, never throws
   SQLite: parameterized SQL, BEGIN IMMEDIATE, UNIQUE(event,user), WAL
UI: single-file HTML, App ↔ AppBridge over postMessage, proxy :5174 → srcdoc sandbox=allow-scripts (origin null)
Security: SHA-256 key hashes + timingSafeEqual, helmet, Host/Origin checks, CORS allow-list, 64KB, rate limit
Tests: 101 vitest (39 unit / 39 integration / 23 security), smoke 21, e2e 9
```
