# Project plan: CampusPulse (version 2)

## Problem statement

Information about campus events is scattered across notice boards and WhatsApp groups, so students miss events.
Organizers book venues by word of mouth, which causes double bookings, and they schedule outdoor events without
checking the weather. Registration is paper or ad-hoc forms, nobody enforces capacity, a full event just turns
people away, and there is no proof at the door that someone registered.

## Objectives

1. Any student can find and register for events by chatting (LLM-driven) or through normal web pages.
2. Organizers create and edit events. Venue and time clashes are caught automatically, and a weather-aware best
   slot is suggested.
3. When an event is full, students join a waitlist and are promoted automatically when a seat frees up.
4. Registered students get a signed QR ticket; organizers check people in at the door, once each.
5. Real accounts: sign-up with email verification, login, two-factor for admins, sessions, password reset.
6. Admins run the campus from a console: users, organizer requests, events, venues, audit log, health, settings.
7. Show the full MCP architecture: host, client, server, tools, resources, prompts, `ui://` views, two transports,
   authentication and role-based access.

## Scope (what version 2 contains)

| Area | Contents |
|---|---|
| MCP server | 13 tools (students see 7), 4 resources, 2 prompts, 3 `ui://` views, stdio and Streamable HTTP, API keys **and** account access tokens, 3 roles, audit log, rate limits |
| Accounts (M1) | argon2id passwords, email and optional SMS codes, rotating refresh cookie, CSRF protection, TOTP 2FA (mandatory for admins), session list |
| Portal and admin console (M3) | landing, browse, My events, tickets, notifications, organizer pages, admin console behind server-side guards; organizer approval flow |
| Chat host (M4) | tool-calling loop with hard limits, Gemini plus an offline mock, edit and cancel events from chat, friendly errors |
| Live features (M5) | waitlist with promotion, signed QR tickets and check-in, live updates (SSE), notification preferences and quiet hours, outbox with retry, recommendations, calendar feed, idempotency keys, optimistic locking, metrics, data export and account deletion |
| Quality (M6) | 256 automated tests, attack tests, a 200-user race, browser suites in Chromium and WebKit, Docker, CI, `npm run demo` |

**Non-goals**
- **OAuth for `/mcp` (M2).** Skipped on purpose; API keys and tokens keep working. Described in
  [SECURITY.md](SECURITY.md) as the production path.
- Payments, multi-campus or multi-tenant support, a mobile app.
- Horizontal scaling: SQLite, the live bus and the rate limits run in one process.
- Real email, SMS and Gemini were not verified here (fakes, the console provider and the mock were used).

## Success criteria

| Criterion | How we measure it | Status |
|---|---|---|
| A student can register from chat and from the pages | `test:portal`, `test:ui`, `smoke` | Verified |
| Seats never go below zero when 200 students race for 10 seats | `npm run test:load` | Verified |
| A full event offers a waitlist; a cancel promotes the first person in the same transaction | `m5core` tests, `test:portal` live promotion | Verified |
| Venue conflicts are rejected, with alternatives offered | integration tests for `create_event` and `update_event` | Verified |
| Outdoor slots on rainy days rank lower | unit tests for `rankSlots` | Verified |
| A student cannot reach organizer or admin functions by any route | `tests/security/` (44 tests) | Verified |
| A forged, edited, expired or reused ticket is refused | `m5core`, `attacks` tests | Verified |
| The demo works offline with no LLM key | mock provider, `npm run demo` | Verified |
| Works with real Gemini, real SMS and real SMTP | needs keys and accounts | **Not verified** |
| Works in Claude Desktop and VS Code | configs in [CONNECT_HOSTS.md](CONNECT_HOSTS.md) | Implemented, not verified here |

## Data sources

| Source | Used for | Notes |
|---|---|---|
| SQLite (`data/campuspulse.db`) | users, accounts, venues, events, registrations, waitlist, check-ins, notifications, outbox, audit log | 21 tables plus a migrations table, created by 3 migrations; seeded with 8 venues, 47 events, 23 users |
| Open-Meteo `v1/forecast` | daily rain probability and temperature, weather alerts | free, no key, 16-day horizon, cached 10 minutes, never throws |
| Campus coordinates | `CAMPUS_LAT` / `CAMPUS_LON` | default Navi Mumbai (19.033, 73.0297) |

## Tools, resources and prompts

| Tool | Roles | Purpose |
|---|---|---|
| `search_events`, `get_event_details` | all | find events; one event with seats, forecast, waitlist size |
| `register_for_event`, `cancel_registration`, `my_registrations` | all (self only) | seats are checked in a transaction |
| `join_waitlist`, `leave_waitlist` | all (self only) | position returned |
| `create_event`, `update_event`, `cancel_event` | organizer (own events), admin | conflicts, `expected_version`, two-step cancel |
| `check_in` | organizer (own events), admin | ticket token or manual entry, once per person |
| `suggest_best_slot`, `event_analytics` | organizer, admin | ranked slots; registrations and fill rate |

Resources: `campus://venues`, `campus://events/{id}`, `campus://policies/event-rules`, `campus://audit/recent`
(admin only). Prompts: `plan_event`, `weekly_digest`. Views: events board, schedule, dashboard.
Full REST and tool reference: [API.md](API.md).

## Team (3 members)

See [TEAM.md](TEAM.md): (1) backend and MCP server lead, (2) host app and AI lead, (3) app screens, testing and
presentation lead.

## Timeline

| Milestone | Content | Acceptance check |
|---|---|---|
| v1 M0 to M7 | MCP server, 3 views, HTTP and API keys, host and mock LLM, tests, docs | smoke 21/21; the original rubric map |
| v2 M1 | accounts, sessions, 2FA | `auth.test.ts`, browser login |
| v2 M2 | OAuth for `/mcp` | **skipped by decision** |
| v2 M3 | portal and admin console, route guards, organizer approval | `portal.test.ts`, `test:portal` |
| v2 M4 | edit and cancel from chat, agent safety limits | `manageEvents.test.ts`, `host.test.ts` |
| v2 M5 | waitlist, tickets, check-in, live updates, preferences, outbox and more | `m5core`, `m5api`, `test:portal` |
| v2 M6 | attack tests, load test, demo, CI, docs | `attacks.test.ts`, `test:load`, `test:live` |

After handover the team works through [TASKS.md](TASKS.md) on their own branches, then rehearses
[DEMO.md](DEMO.md) and [VIVA.md](VIVA.md).
