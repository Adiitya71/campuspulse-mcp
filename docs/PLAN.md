# Project plan: CampusPulse

## Problem statement

Information about campus events is scattered across notice boards and WhatsApp groups, so students miss
events. Organizers book venues by word of mouth, which leads to double bookings, and they schedule outdoor
events without checking the weather. Registration happens on paper or in ad-hoc forms, and nobody
enforces capacity.

## Objectives

1. Any student can discover and register for events through natural language (LLM-driven) or through an
   interactive UI inside the chat.
2. Organizers can create events. Venue and time conflicts are detected automatically, and a weather-aware
   "best slot" is suggested.
3. Organizers (their own events) and admins (all events) can see registration analytics.
4. Demonstrate the full MCP architecture: host, client, server, tools, resources, prompts, UI resources,
   two transports, authentication and access control.

## Scope

**In scope:**
- One MCP server with:
  - 13 tools, 4 resources and 2 prompts.
  - 3 `ui://` views.
  - stdio and Streamable HTTP transports.
  - API-key authentication with 3 roles.
  - Audit log and rate limiting.
- A web host with:
  - An LLM loop (Gemini, with an offline mock).
  - Sandboxed view rendering.
  - A JSON-RPC inspector panel.
  - A role switcher.
- Seeded realistic data in SQLite, and a live forecast from Open-Meteo.
- Tests, Docker, CI, and documentation for the team, the demo and the viva.

**Non-goals:**
- Real user sign-up or SSO. API keys are issued by the seed script. OAuth 2.0 is described in
  [SECURITY.md](SECURITY.md) as the production path.
- Payments, notifications and email.
- Multi-campus or multi-tenant support.
- A mobile app.
- Horizontal scaling. SQLite runs on a single node, which is fine for one campus.

## Success criteria

| Criterion | How we measure it | Status |
|---|---|---|
| A student can register from chat and from the UI | Browser e2e step "Register inside the sandbox", plus smoke | Verified |
| Venue conflicts are always rejected, with alternatives offered | Integration tests for `create_event` conflicts | Verified |
| Outdoor slots on rainy days rank lower | Unit tests for `rankSlots`, and the live forecast in smoke | Verified |
| A student cannot see or call organizer tools | Security tests for list filtering and hidden-tool calls | Verified |
| The demo works with no internet access and no LLM key | Mock provider + `WEATHER_DISABLED=1` smoke run | Verified |
| Works in a real MCP host | Claude Desktop and VS Code configs in [CONNECT_HOSTS.md](CONNECT_HOSTS.md) | Implemented, not verified here |

## Data sources

| Source | Used for | Notes |
|---|---|---|
| SQLite (`data/campuspulse.db`) | Users, venues, events, registrations, audit log | Seeded with 8 venues, 47 events over the next 30 days, 23 users |
| Open-Meteo `v1/forecast` | Daily rain probability and temperature at the campus coordinates | Free, no key. 16-day horizon. Responses are cached for 10 minutes. |
| Campus coordinates | `CAMPUS_LAT` / `CAMPUS_LON` | Default: Navi Mumbai, India (19.033, 73.0297) |

## Tools, resources and prompts

| Tool | Roles | Purpose | View |
|---|---|---|---|
| `search_events` | all | Filter by text, category, date range and venue; paginated | events board |
| `get_event_details` | all | One event with seats left, the forecast, and attendees (admin or the event's organizer only) | event detail (events view) |
| `register_for_event` | all (self only; admin may register others) | Capacity, duplicates and idempotency | called from the UI |
| `cancel_registration` | all (self only; admin may cancel others) | Frees the seat; idempotent; closed once the event started | called from the UI |
| `my_registrations` | all (always the caller's own) | Upcoming registrations with seats left and weather; no parameters | events view, "My events" mode |
| `create_event` | organizer, admin | Validation, conflict detection, alternatives on conflict | schedule |
| `suggest_best_slot` | organizer, admin | Ranks free slots, with a rain penalty for outdoor venues | schedule |
| `event_analytics` | organizer (own events), admin (all events) | Registrations, fill rate, top categories, 28-day timeline | analytics (dashboard view) |

Resources: `campus://venues`, `campus://events/{id}`, `campus://policies/event-rules`, and
`campus://audit/recent` (admin only).
Prompts: `plan_event` and `weekly_digest`.

## Roles (team of 4)

See [TEAM.md](TEAM.md). In brief:
- Member 1: server and data.
- Member 2: UI and MCP Apps.
- Member 3: security, auth and deployment.
- Member 4: host, LLM and testing.

## Timeline

Milestones M0 to M7 were built and checked in order. The commit history mirrors this table.

| Milestone | Content | Acceptance check |
|---|---|---|
| M0 | Scaffold, tooling, git | `npm install`, lint and typecheck are clean |
| M1 | DB schema, seed, repositories, weather service | Unit tests pass; the seed reports its counts |
| M2 | 13 tools, 4 resources, 2 prompts over stdio | Integration tests through an in-memory MCP client |
| M3 | 3 `ui://` views | Views render in jsdom with a real AppBridge; `callServerTool` works |
| M4 | Streamable HTTP, API keys, RBAC, rate limits | Security tests and curl checks |
| M5 | Web host, LLM loop, sandbox proxy, inspector | Smoke run and browser e2e |
| M6 | Test hardening, TESTING.md | 100 tests, a 44-row key-case table and a bug log |
| M7 | Docs, Docker, CI, fresh-clone check | `npm install && npm run build && npm test && npm run smoke` passes in a fresh copy |

Suggested team schedule after handover (4 weeks):
- Week 1: everyone reads their "must be able to explain" list in [TASKS.md](TASKS.md).
- Weeks 2–3: each member works through their backlog on their own branch.
- Week 4: rehearse the demo in [PRESENTATION.md](PRESENTATION.md) and the viva in [VIVA.md](VIVA.md).
