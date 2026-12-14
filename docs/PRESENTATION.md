# Presentation and demo

Three speakers: **M1** backend and MCP server lead, **M2** host app and AI lead, **M3** screens, testing and
presentation lead. The step-by-step live script is [DEMO.md](DEMO.md); this file is the slide plan and the fallbacks.

## 10-slide outline (about 8 minutes, plus the 5-minute demo)

| # | Slide | Speaker | Speaker notes |
|---|---|---|---|
| 1 | **CampusPulse**: a campus event app built on MCP | M3 | One line: "Find, register for and manage campus events by chatting or by clicking, with real weather and real accounts." |
| 2 | The problem | M3 | Scattered notices, double-booked venues, rained-out events, full events with no fallback, no proof at the door |
| 3 | Why MCP | M2 | One server works with any host (Claude, VS Code, our own). Tools, resources, prompts and UI are standard. |
| 4 | Architecture: host, client, server | M2 | Diagram from ARCHITECTURE.md. Stdio locally, Streamable HTTP when deployed; the browser pages use `/api`, the chat uses `/mcp`. |
| 5 | The server: 13 tools (students see 7), 4 resources, 2 prompts | M1 | Conflict detection, rain-penalized slots, SQLite `BEGIN IMMEDIATE`, one service layer shared by tools, REST and the console |
| 6 | Accounts and security | M1 | argon2id, 15-minute tokens with a rotating refresh cookie, mandatory admin 2FA, three-layer role checks, 15 attack tests |
| 7 | Waitlist, tickets and live updates | M1 | A cancel promotes the next student in the same transaction; signed QR ticket; check-in once per person; SSE |
| 8 | The chat host and MCP Apps | M2 | Tool-calling loop with hard limits; Gemini or the offline mock; the inspector shows every JSON-RPC message; `ui://` views in a double-iframe sandbox |
| 9 | Testing | M3 | 256 vitest tests plus browser suites in Chromium and WebKit, a 200-user race for 10 seats, and what we did **not** verify |
| 10 | Results and next steps | M3 | Rubric map; OAuth for `/mcp` (skipped on purpose), real Gemini and SMS, scale-out |

## Live demo

Run `npm run demo` first; it prints the logins. Follow the 5-minute table in [DEMO.md](DEMO.md): sign up and
verify, register, waitlist and live promotion, chat (events board view), organizer check-in, admin console.

For the chat part, with the inspector open:

| Step | Who | Do | Say |
|---|---|---|---|
| Student chat | M2 | `show tech events this week` | "A student sees 7 of 13 tools; the list is filtered on the server." The inspector shows `tools/list` and `tools/call search_events`. |
| Register from the view | M3 | click **Register** on a card | "This call came from inside the sandboxed view, through the host, with the student's token." |
| Refusal | M2 | `show registration analytics` as a student | "Even if the model asked, the server answers FORBIDDEN." |
| Organizer | M1 | `best slot for a 2h event at the Central Lawn` | The schedule view; rainy days score lower. "Score = 100 - 0.6 x rain% for outdoor venues." |
| Analytics | M3 | `show analytics` | The dashboard chart (own events only; admins see all). |

## Fallbacks

- **No internet:** start with `WEATHER_DISABLED=1`; weather shows "unavailable", everything else works.
- **Gemini fails or no key:** keep `LLM_PROVIDER=mock` (the default). The MCP traffic is identical.
- **Port busy:** `for p in 3001 5173 5174; do lsof -ti tcp:$p | xargs kill -9; done`, then `npm run demo`.
- **Wrong state in the demo data:** `npm run demo -- --fresh`.
- **Host will not start:** run `npm run smoke` live (21 checks), then show `docs/screenshots/`.
- **Laptop fails:** present the screenshots and [TEST_RESULTS.md](TEST_RESULTS.md).
- Use `127.0.0.1`, not `localhost`.

## One-page cheat sheet

```
Browser pages  ->  /auth (accounts)   /api (portal + admin REST, bearer token only)   /stream (SSE)
Chat host      ->  /mcp  (API key or access token)  tools filtered by role
Host (host/)   ── agent.ts loop (limits: 30s model, 20s tool, 90s turn, 4 calls/step, repeats stopped) ── Gemini | Mock
Server (server/src)
   tool call: policy (before validation) -> zod strict -> idempotency -> run -> audit -> error mapper
   services: eventsService, waitlist, tickets, outbox, bus, recommendations, calendar, weatherAlerts, privacy, jobs
   SQLite: parameterized SQL, BEGIN IMMEDIATE, UNIQUE/PRIMARY KEYs for registrations, waitlist, check-ins, WAL
UI: single-file HTML views, App <-> AppBridge over postMessage, proxy :5174 -> srcdoc sandbox=allow-scripts
Security: argon2id, JWT HS256 15 min, rotating refresh cookie + CSRF, TOTP for admins, HMAC tickets, rate limits
Tests: 256 vitest (78 unit / 134 integration / 44 security), test:ui 55, test:portal 24, smoke 21, test:load
```
