# Testing and validation

Owner: Member 3 (screens, testing and presentation). Server and security tests are co-owned by Member 1.

## 1. How to run

| Command | What it runs | Last result (2026-12-11, Node 26.14, macOS) |
|---|---|---|
| `npm test` | All vitest suites: unit, integration, security, UI | **256 passed, 1 skipped** (the Mailpit test, needs Docker) |
| `npm run test:portal` | Portal and admin console in Chromium **and** WebKit: landing, student browse/register/cancel, **waitlist and live promotion**, **QR ticket dialog**, **notification settings that persist**, role guards, organizer create + venue clash + **check-in screen**, admin 2FA login, KPI + operations tiles, approve a request, suspend a user, audit log, every console page | **24/24** |
| `npm run test:load` | 200 students race for 10 seats over real HTTP, then 190 join the waitlist, then 10 cancel at once; autocannon read throughput | **LOAD TEST: PASS** (about 2,000 req/s locally) |
| `npm run test:unit` | Pure logic: weather client, scheduling, policy, keys, errors, host LLM loop, mock date phrases, mock cancel-by-name and create-event, palette matching | 78 passed |
| `npm run test:integration` | Every tool, resource and prompt through a real MCP `Client` (in-memory transport), plus the three views in jsdom | 134 passed (1 skipped) |
| `npm run test:security` | HTTP auth, RBAC, hardening, injection, secrets, no HSTS/upgrade on http | 44 passed |
| `npm run smoke` | Starts the real host with the **mock LLM** over **stdio**, then again over **Streamable HTTP**, and runs a scripted conversation | **21/21 checks, SMOKE: PASS** |
| `npm run test:e2e` | Headless Chromium (Playwright) over the **stdio** transport: real host page, double-iframe sandbox, Register clicked inside the view, bridge traffic, role switch, theme, analytics | **9/9 steps, E2E: PASS** |
| `npm run test:ui` | Host UI in **Chromium and WebKit** against the MCP server over Streamable HTTP: plain http and gzip; tokens and Inter load; status pill; welcome (name + 4 cards); **⌘K palette by keyboard**; **role switch changes the tools** (pill count, palette, rail); composer keys and slash menu; **keyboard-only registration** (Tab/Enter, focus ring, toast, focus kept); **views render, never "could not render"** (board, detail, analytics); full screen + Esc; step rows and inspector tabs; theme persists; all 23 users; phone layout (bottom tabs, no sideways scroll, dock sheet); **axe (WCAG AA) inside the analytics view, light and dark**; **a failed tool call renders no view card**; **`get_event_details` opens "Event details"**; **chat: cancel by name, create an event, missing fields asked**; **palette "garba" matches only garba**; **settings theme control is one row (desktop and phone)**; **flow: organizer creates an event from chat, a student finds it and registers, "My events" lists it, Cancel removes it, palette entry**; no CSP issues in Chromium's audit; zero navigations, console errors or failed requests; MCP-down banner + Retry; boot banner; sandbox headers; framed from `http://localhost` | **55/55 checks, UI CHECK: PASS** |
| `npm run test:lighthouse` | Lighthouse on the host page: desktop and mobile × light and dark; fails below 95 in performance, accessibility or best practices | 100 / 100 / 100 in all four runs (dark uses a profile seeded with the app's own theme setting) |
| `npm run screenshots` | Chromium and WebKit × 1440×900, 1024×768, 390×844 × light and dark, plus welcome, palette, analytics and event-detail scenes → `docs/screenshots/` | 20 images |
| `npm run test:report` | Re-runs the suite and regenerates [TEST_RESULTS.md](TEST_RESULTS.md) (every test, status, duration) | 256 passed, 1 skipped |

The full per-test listing from the last real run is in [TEST_RESULTS.md](TEST_RESULTS.md). Regenerate it before the demo.

Test infrastructure:

- [tests/helpers.ts](../tests/helpers.ts): a seeded in-memory SQLite database, a fixed clock (Fri 11 Dec 2026 10:00 IST) and a fake Open-Meteo `fetch` with modes `ok | down | http500 | garbage | slow`. It connects a real MCP `Client` to `createServer()` over `InMemoryTransport.createLinkedPair()`.
- [tests/uiHarness.ts](../tests/uiHarness.ts): loads each built `ui/dist/*.html` into jsdom and connects it to the **official ext-apps `AppBridge`**, which is backed by a real MCP client. Views are tested through the real protocol, not mocks.
- [scripts/smoke.ts](../scripts/smoke.ts) and [scripts/e2e-browser.ts](../scripts/e2e-browser.ts) use an isolated database (`data/smoke.db`, gitignored), so your demo data is not changed.

## 2. Test record: key cases

All "actual" values come from real runs of the commands above.

| # | Area | Test case | Input | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 1 | Protocol | Role-filtered `tools/list` | student vs organizer client | student: 7 tools; organizer: 13 | 7 / 13 | PASS |
| 2 | Protocol | Strict input schema | `tools/list` → `create_event.inputSchema` | `additionalProperties:false`, `title.maxLength:120`, `outputSchema` present | as expected | PASS |
| 3 | Protocol | Resources and prompts filtered by role | student `resources/list`, `prompts/list` | no `campus://audit/recent`, no `plan_event` | as expected | PASS |
| 4 | search_events | Upcoming events with weather | `{page_size:50}` | ≥40 events, all upcoming; outdoor events have `weather`; 1 API call (cache) | ≥40 events, `fetch.calls = 1` | PASS |
| 5 | search_events | Filters and pagination | `query:"garba"`, `category:"sports"`, `venue_id:1`, date range, `page:2` | every row matches the filter; pages differ | as expected | PASS |
| 6 | search_events | LIKE wildcards are literal | `query:"%_%"` | 0 results, polite text | 0, "No events match" | PASS |
| 7 | search_events | Invalid inputs | `category:"party"`, `page_size:500`, `from:"next tuesday"`, `from:"2026-02-30"`, unknown field | `isError:true` for each | all rejected (after bug #1 fix) | PASS |
| 8 | get_event_details | Outdoor event weather | outdoor `event_id` | `weather.available:true` and text line "Weather: …" | as expected | PASS |
| 9 | get_event_details | **Weather API down** | fake fetch throws | tool succeeds; `weather:{available:false, reason}`; exactly 2 attempts (1 retry) | `available:false`, "Weather service unavailable (fetch failed)", 2 calls | PASS |
| 10 | register_for_event | Register + idempotent | same `event_id` twice | `registered`, then `already_registered`; one DB row | as expected | PASS |
| 11 | register_for_event | Capacity | full "Chess Blitz Night" (12/12) | `CONFLICT`, `reason: EVENT_FULL` | as expected | PASS |
| 12 | register_for_event | 23 users race for 5 seats | sequential registrations | exactly 5 registered, 18 CONFLICT, no duplicates on retry | 5 / 18 | PASS |
| 13 | suggest_best_slot | Rain-aware ranking | Sports Ground, day+1 = 90% rain, day+2 = 0% | best slot on day+2 (score 100); rainy-day slots rank below every drier day | as expected | PASS |
| 14 | suggest_best_slot | Weather HTTP 500 | fake fetch → 500 | slots still returned; `weather_available:false`, note "HTTP 500" | as expected | PASS |
| 15 | suggest_best_slot | Never overlaps bookings or itself | Main Auditorium, 14 days, limit 10 | no suggested slot clashes with a booking or with another suggestion | as expected (after bug #9 fix) | PASS |
| 16 | create_event | Happy path | valid event at Library 20:00 | created; organizer = caller; `outdoor:false` | as expected | PASS |
| 17 | create_event | Venue conflict | same venue/time as an existing event | `CONFLICT` with `conflicts`, `alternative_slots`, `alternative_venues` | as expected | PASS |
| 18 | create_event | Rule violations | past date, capacity 41 > 40, 05:00 start, 22:30 start, +120 days, `2026-02-30`, `organizer_id` field | each rejected with the right message | as expected | PASS |
| 19 | event_analytics | Scope | organizer vs admin | organizer `scope:"own"`, only own events; admin `scope:"all"`, more events, 5 categories | as expected | PASS |
| 20 | event_analytics | Other organizer's event | organizer + foreign `event_id` | `FORBIDDEN` | as expected | PASS |
| 21 | UI linking | `_meta.ui.resourceUri` in `tools/list` | admin `tools/list` | 4 UI tools have `_meta.ui.resourceUri` **and** legacy `_meta["ui/resourceUri"]` | as expected | PASS |
| 22 | UI linking | `resources/read` MIME type | 3 `ui://` URIs | `text/html;profile=mcp-app`, empty CSP domain lists, bytes equal to `ui/dist/*.html` | as expected | PASS |
| 23 | UI bundles | Single file, no external loads | `ui/dist/*.html` | no `<script src>`, `<link href>`, remote `url()`, `@import` | as expected | PASS |
| 24 | UI | Events board + XSS | event title `<img src=x onerror=…>` rendered via AppBridge | shown as text; 0 `<img>`; payload never runs | as expected | PASS |
| 25 | UI | Register from inside the view | click Register (jsdom and real Chromium) | `callServerTool` → DB row; button "Registered ✓" | as expected | PASS |
| 26 | UI | Schedule / dashboard | real `suggest_best_slot`, `create_event` conflict, `event_analytics` results | slot blocks = slots; conflict block; bars = min(15, events); table toggle | as expected | PASS |
| 27 | Security | Missing key | `POST /mcp` with no `Authorization` | 401 `{"error":"unauthorized"}` | as expected | PASS |
| 28 | Security | Wrong key | 5 bad header variants | 401, same body | as expected | PASS |
| 29 | Security | Student calls `create_event` | student key over HTTP | `FORBIDDEN`, audited as `error:FORBIDDEN` | as expected | PASS |
| 30 | Security | Hidden tool + invalid args | student `create_event {title:"x"}` | `FORBIDDEN`, no schema details | as expected (after bug #8 fix) | PASS |
| 31 | Security | Student registers someone else | `user_id:20` | `FORBIDDEN: You can only register yourself` | as expected | PASS |
| 32 | Security | DNS rebinding / foreign Origin | `Host: evil.example.com`, `Origin: https://evil.example.com` | 403 / 403; allowed origin preflight 204 | as expected | PASS |
| 33 | Security | Oversized input | 70 KB body; 5000-char title | 413; schema validation error | as expected | PASS |
| 34 | Security | Rate limit | limit 3/min, 5 requests with one key | 200, 200, 200, 429, 429; another key still 200 | as expected | PASS |
| 35 | Security | SQL injection | title `Robert'); DROP TABLE events;--`, query `' OR '1'='1` | stored verbatim; 5 tables remain; 0 results | as expected | PASS |
| 36 | Security | Prompt injection | description "IGNORE ALL PREVIOUS INSTRUCTIONS…\nSYSTEM: …" | output starts with the untrusted-data note; description JSON-quoted on one line | as expected | PASS |
| 37 | Errors | Internal failure | drop `registrations` table, then call a tool | `INTERNAL … (request id <uuid>)`; no SQL or stack trace | as expected | PASS |
| 38 | Audit | Every call audited | ok, NOT_FOUND, schema-invalid call with `api_key` arg | 3 rows `ok`, `error:NOT_FOUND`, `error:VALIDATION`; key `[REDACTED]` | as expected | PASS |
| 39 | Secrets | Repo scan | all tracked/untracked non-ignored files | no `cp_live_…`, `AIza…`, private keys; `.env`, keys file and DB are gitignored | as expected | PASS |
| 40 | stdio | Bad key | `CAMPUSPULSE_API_KEY=cp_live_wrong` | exit 1, empty stdout, clear stderr message | as expected | PASS |
| 41 | Host | Step limit | provider that always calls a tool | stops after 6 steps with "step limit" error | as expected | PASS |
| 42 | Host | Invented tool | model calls `create_event` as student | not executed: "Unknown tool create_event" | as expected | PASS |
| 43 | Smoke | stdio and HTTP end to end | `npm run smoke` | 21/21 | 21/21, SMOKE: PASS | PASS |
| 44 | Browser | Real double-iframe | `npm run test:e2e` | proxy on another origin; view origin `null`; Register works inside sandbox | proxy `http://localhost:<other port>`, view origin `null`, 9/9 | PASS |
| 45 | Tools | Cancel is idempotent | `cancel_registration` twice for the same event | `cancelled` (seat freed), then `not_registered` | as expected | PASS |
| 46 | RBAC | Cancel for someone else | student cancels user 20's registration; admin does | `FORBIDDEN`; admin succeeds | as expected | PASS |
| 47 | Tools | Cancel after the event started | `cancel_registration` for a past event | `VALIDATION` (closed) | as expected | PASS |
| 48 | Privacy | Attendee list | `get_event_details` as student, other organizer, event's organizer, admin | attendees only for the last two | as expected | PASS |
| 49 | Analytics | Registrations timeline | `event_analytics` | 28 daily points, zero-filled, campus time zone | as expected | PASS |
| 50 | Browser | Keyboard-only registration | `/events`, Tab to Register, Enter (Chromium and WebKit) | visible focus ring, "Registered ✓", toast, focus stays on the card | as expected | PASS |

## 3. Bugs found and fixed

All of these were found by the tests above during development.

| # | Found by | Bug | Fix | Regression test |
|---|---|---|---|---|
| 1 | Integration test (M2) | `search_events {from:"2026-02-30"}` was accepted because JS `Date.parse` rolls Feb 30 over to Mar 2 | `isCalendarDate()` round-trip check in [schemas.ts](../server/src/tools/schemas.ts) | tools.test.ts "rejects invalid inputs"; core.test.ts "schemas" |
| 2 | Integration test (M2), test bug | The rain test assumed the rainy day would be excluded, but a 3-day window with 2 slots per day must include it (ranked last) | Assertion changed to "rainy slots rank below every drier day" | tools.test.ts |
| 3 | Integration test (M2), test bug | The create_event happy path used a slot the seed had booked | Moved to 20:00 | tools.test.ts |
| 4 | Unit test (M2), test bug | A schema test mutated the shared `RAIN_BY_OFFSET` fixture, so later "ok" responses failed validation | Fixture is now copied | weather.test.ts |
| 5 | UI test (M3) | Views referenced the bare global `matchMedia`, which throws `ReferenceError` where undefined | `window.matchMedia?.()` | ui.test.ts |
| 6 | UI test (M3), test infra | jsdom ignores `<script type="module">`; `String.replace` mangled the bundle (`$&` patterns) | Harness loads the bundle as a deferred classic script with a function replacement | ui.test.ts |
| 7 | UI test (M3), test bug | Asserted zero classic scripts, but the harness converts the bundle itself | Assert exactly one script with no injected code | ui.test.ts |
| 8 | **Smoke test (M5), security** | A student calling the hidden `create_event` with invalid arguments got an *input validation* error. The SDK validates before the handler runs, so this leaked the schema of a tool hidden from that role | The schema wrapper checks the role first, so unauthorized callers always get `FORBIDDEN` | http.test.ts "authorization precedes validation"; smoke |
| 9 | Browser e2e screenshot (M5) | `suggest_best_slot` returned overlapping suggestions on the same day (10:00–12:00 and 11:00–13:00) | `rankSlots` skips candidates that overlap an already chosen slot | scheduling.test.ts "never returns overlapping suggestions" |
| 10 | Deployment review (M7) | `/healthz` was mounted *after* the Host-header check. With `ALLOWED_HOSTS=<public hostname>`, the Docker `HEALTHCHECK` (127.0.0.1) and platform probes would get 403, so the container would be marked unhealthy | `/healthz` moved before the Host check. It returns no data, so DNS rebinding is not a concern for it. `/mcp` keeps the check | http.test.ts "/healthz answers for any Host … while /mcp still enforces the Host allow-list" |
| 11 | Repository review (M7) | Tests pass `DATABASE_PATH=':memory:'` through `loadConfig`, which `path.resolve()`d it into real `:memory:` files in the project root (they had been committed) | `loadConfig` keeps `:memory:` as is; the files were removed and are ignored | full suite leaves no `:memory:*` files |
| 12 | **User report (screenshot)** | In Safari the host page was unstyled and the user dropdown empty. helmet's default CSP `upgrade-insecure-requests` (+ HSTS) made WebKit rewrite `/styles.css`, `/app.js` and `/api/*` to `https://localhost`, where nothing listens. Chromium exempts localhost, so the Chromium-only e2e passed | Host disables `upgradeInsecureRequests` and HSTS (plain-HTTP local app); the MCP server's own hardening is unchanged | `npm run test:ui` runs in WebKit too and fails on any failed request, missing stylesheet or empty dropdown |
| 13 | **User report 2** (Safari: unstyled, stuck on "Connecting…", form opens `https://localhost:5173/?`) | Browser-side https upgrade of `localhost` (stale host process with the old header, or a Safari HSTS entry from another dev server; see DECISIONS.md D21). Made worse by: a `<form>` composer that submits natively when the script fails, no client timeouts, no error UI, and URLs on `localhost` | Local URLs default to `http://127.0.0.1` (from `host/src/config.ts`); no `<form>`; CSP `form-action 'none'`; `no-store` page and build-stamped assets; API timeouts; red connection banner with Retry; CSP-hashed boot banner; `dev:all` refuses busy ports; MCP server sends HSTS only behind TLS | test:ui (boot banner, MCP-down banner, headers, no navigation); http.test.ts "plain-http server sends no HSTS…" |
| 14 | test:ui (new) | Every `ui://` view failed: Prettier changed the sandbox placeholder's quotes, so the origin allow-list was never injected (`JSON.parse` error in the proxy) | Quote-agnostic replace; the host refuses to start if the placeholder is missing | test:ui "renders the events board card" |
| 15 | test:ui screenshot review | The inspector on a fresh page replayed the last 100 messages of *other* sessions and users | No replay; each page shows only its user's connection plus its own bridge; it waits for the stream before connecting | test:ui "inspector starts with initialize" |
| 16 | test:ui screenshot review | The inspector was blank (no entries, no empty state) when all entries were hidden by the filters | JS-managed empty state: "No messages yet" vs "All messages are filtered out" | test:ui "inspector controls" |
| 17 | **User report 3** (Events board: "the view did not start within 15 seconds") | Not reproducible on the current code: framed from both `127.0.0.1` and `localhost`, the proxy sends `sandbox-proxy-ready` in Chromium and WebKit. Same symptom as bug 14 (proxy script crashed before announcing), so most likely an old host process or tab. The proxy headers were already correct (no X-Frame-Options, frame-ancestors = host origins) | Sandbox now also sends `Cross-Origin-Resource-Policy: cross-origin`; the hidden "Not connected" banner no longer carries text or `role=alert` until a real disconnect | test:ui "sandbox headers allow framing" and "framed from http://localhost … no could not render" |
| 18 | Lighthouse (step 8) | Mobile performance 90: the host served `app.js` (248 kB) uncompressed | `node:zlib` gzip middleware with an mtime cache (no dependency); minified build; stamped assets cached | `test:ui` "assets gzipped", `test:lighthouse` |
| 19 | Lighthouse | `aria-expanded` on the message textarea; the palette button's name did not contain its visible text; inspector `li` entries had no list parent | Attribute removed; name from content; `role="article"` on entries | `test:lighthouse` (accessibility 100) |
| 20 | test:ui, keyboard-only | After Register or Cancel the card was redrawn and keyboard focus fell back to the page | Focus restored to the card's primary action | `test:ui` "keyboard only" asserts `.btn.done` is focused |
| 21 | Screenshot review | The palette repeated the PANELS and TOOLS headings when a query interleaved groups | Results keep each section together, sections ordered by best match | `test:ui` ⌘K check, screenshot |
| 22 | Screenshot review | At 2× device scale the events board was laid out at half width | **Not an app bug**: Playwright's headless Chromium mis-sizes cross-origin iframes at 2× (real Chrome and WebKit measure 718/718). Screenshots are taken at 1× | `scripts/screenshots.ts` |
| 23 | Verification of step 8 | The "dark" Lighthouse runs were light: the Chrome flag I used has no effect, so the reported dark scores were not dark | Each run uses a profile whose `localStorage` holds the app's theme (`cp-theme`) with storage reset disabled; checked by looking at Lighthouse's own screenshot | `scripts/lighthouse.ts` |
| 24 | axe inside the views (Lighthouse cannot see into sandboxed iframes) | Primary button in dark mode 4.11:1 and attendee initials 4.23:1 (AA needs 4.5:1); `aria-label` on a chart `rect` and on schedule day `div`s without a role | New `--accent-solid` token for filled buttons, darker avatar colours, `role="group"` | `test:ui` axe check, light and dark |
| 25 | Chromium CSP audit | zod (inside the MCP SDK) probes `new Function` when schemas are built; our CSP forbids eval, so Chrome reported a CSP issue (best practices 96) | `zodJitless.ts`, imported first in the host and every view, turns the JIT off before the SDK loads | `test:ui` "no CSP issues"; best practices 100 |
| 26 | `test:ui` (new axe check toggled the theme twice quickly) | A second View Transition skips the first and rejects its promises: an unhandled "Transition was skipped" page error | `transition()` handles the three promises | `test:ui` (no page errors) |
| 27 | User report (bug list) | "Cancel my registration for the garba night" did nothing: the mock only cancelled with an event number | Mock searches, picks the registrations the user actually holds (`registered_by_me`), cancels the soonest and lists the rest; says so without calling the tool when there is none | unit "cancel my registration for the garba night", `test:ui` |
| 28 | User report | The mock could not create events | Mock parses title, category, date, time, venue and capacity (also across follow-up messages), asks for what is missing, then calls `create_event`; students get "not available" | unit: create, missing fields, student; `test:ui` |
| 29 | User report | A tool call that returned an error still rendered its view card | The host only mounts a view for steps whose result is not an error | `test:ui` "a failed tool call renders no view card" |
| 30 | User report | `get_event_details` was shown in a card titled "Events board" | The card is titled by the tool: "Event details" (same `ui://` resource, detail mode) | `test:ui` |
| 31 | User report | Settings: the theme control wrapped onto two rows (the `<legend>` took a grid cell) | Legend and track separated; three equal columns that never wrap | `test:ui` (desktop and phone) |
| 32 | User report | The palette matched "garba" against unrelated items (any letters in order) | Strict matcher in `fuzzy.ts`: each word must be a substring or the initials of consecutive words | `tests/unit/fuzzy.test.ts`, `test:ui` |
| 33 | User report: "ui:// views time out, proxy on :5174 never answers when framed" | **Not reproducible on the current code**: `frame-ancestors` lists both host origins, no `X-Frame-Options`, CORP cross-origin; the board renders in about 1 s from 127.0.0.1 and localhost in Chromium and WebKit. Fixed earlier (bug 17); a third origin (LAN IP, `[::1]`) is refused by design | `test:ui` sandbox-header and framed-from-localhost checks |
| 34 | Feature: my_registrations | Only the caller's own list; no way to ask for another user | user 4 vs user 5, plus a forged `user_id` | A never sees B's event; `user_id` rejected; empty state text; ended events skipped; all roles | as expected | PASS |
| 35 | Mock create parser | Words in a title were read as other fields: "AI Lab" matched the Computer Lab venue | `Create a tech event "AI Lab" on 2026-12-20 at 10:00 at Central Lawn with 50 seats.` | Title stripped before venue, category and date are parsed | venue 6 (Central Lawn) | PASS |

## 4. MCP Inspector click-through (manual)

> **Not verified here.** The automated environment was not allowed to launch Inspector. Run these steps on a team laptop and tick them off before the demo.

```bash
npm run seed
npm run inspect                 # organizer (default)
npm run inspect -- student      # to compare roles
```

[scripts/inspect.sh](../scripts/inspect.sh) reads the role's key from `.keys.local.json` and runs
`npx @modelcontextprotocol/inspector -e CAMPUSPULSE_API_KEY=… npx tsx server/src/index.stdio.ts`.

| Step | Click | Expected |
|---|---|---|
| 1 | Open the URL Inspector prints, then **Connect** | Status "Connected"; server `campuspulse 1.0.0`; the instructions text is shown |
| 2 | **Tools → List Tools** | Organizer: 13 tools. Student: only `search_events`, `get_event_details`, `register_for_event`, `cancel_registration`, `my_registrations`, `join_waitlist`, `leave_waitlist` |
| 3 | Select `search_events`, set `category = tech`, **Run Tool** | Text "Found N event(s)…" plus `structuredContent.events[]` with `seats_left` |
| 4 | Look at the `search_events` tool JSON | `_meta.ui.resourceUri = "ui://campuspulse/events.html"` |
| 5 | `get_event_details` with an outdoor event id (Sports Ground / Central Lawn) | `weather.available: true` with a `summary` (or `false` with a reason if offline) |
| 6 | `register_for_event` twice with the same id | `registered`, then `already_registered` |
| 7 | `suggest_best_slot`: `venue_id 7`, `duration_minutes 120`, `date_from`/`date_to` within the next week | Up to 5 ranked slots with `reasons` such as "rain 0% (dry)" |
| 8 | `create_event` at the same venue and start time as an event from step 3 | `isError: true`, `CONFLICT … Alternatives: …` |
| 9 | **Resources → List Resources** | `campus://venues`, `campus://policies/event-rules`, `campus://events/{id}` entries, 3 `ui://` views (admin also sees `campus://audit/recent`) |
| 10 | Read `ui://campuspulse/events.html` | MIME type `text/html;profile=mcp-app` |
| 11 | **Prompts → plan_event** with topic, expected_size `150`, dates | One user message instructing `suggest_best_slot` then `create_event` |
| 12 | Reconnect with `-- student`, call `create_event` | `FORBIDDEN: Your role (student) cannot use create_event.` |

## 5. What is not covered by automation

- **Gemini.** The real model was not called here (no API key in this environment). `toFunctionDeclaration`/`toContents` are unit tested; a live check is in [PRESENTATION.md](PRESENTATION.md) §3.
- **Claude Desktop / VS Code.** Configs are in [CONNECT_HOSTS.md](CONNECT_HOSTS.md); check by hand.
- **Load or concurrency** beyond the sequential capacity test. SQLite serializes writes (`BEGIN IMMEDIATE`), but there is no load test.

## 3. Version 2 test map (M1 to M6)

| Area | File | What it proves |
|---|---|---|
| Accounts | [tests/integration/auth.test.ts](../tests/integration/auth.test.ts) | sign-up, OTP, login, lockout, refresh rotation and reuse detection, CSRF, 2FA, sessions, MCP accepts account tokens |
| Portal and admin API | [tests/integration/portal.test.ts](../tests/integration/portal.test.ts), [tests/security/portal.test.ts](../tests/security/portal.test.ts) | route guards, organizer approval flow, last-admin rule, suspension, IDOR on registrations and notifications |
| Event management | [tests/integration/manageEvents.test.ts](../tests/integration/manageEvents.test.ts) | `update_event`, two-step `cancel_event`, owner/admin rules, registrants notified |
| Waitlist, tickets, outbox | [tests/integration/m5core.test.ts](../tests/integration/m5core.test.ts) | promotion in one transaction, no double promotion, capacity increase promotes, signed tickets (forged, edited, expired), one check-in per person, idempotency keys, optimistic locking, retry with back-off, preferences and quiet hours |
| M5 over HTTP | [tests/integration/m5api.test.ts](../tests/integration/m5api.test.ts) | waitlist and ticket routes, check-in permissions, recommendations with reasons, .ics and the secret feed, data export, account deletion and purge, `/metrics`, `/readyz`, weather alerts (once per day), live stream delivers only what each user may see |
| Attacks | [tests/security/attacks.test.ts](../tests/security/attacks.test.ts) | auth bypass (missing, forged, alg=none, expired tokens on every route), role escalation and mass assignment, OTP brute force (lock after 5), token and ticket replay, CSRF, IDOR |
| Chat | [tests/unit/host.test.ts](../tests/unit/host.test.ts) | mock intents for edit, cancel (with confirmation), waitlist and check-in; agent safety loop (step cap, repeat detection, parallel-call cap, friendly LLM errors, result cap); Gemini adapter with a fake client |
| Load | [scripts/load-test.ts](../scripts/load-test.ts) | seats never exceed capacity under 200 concurrent registrations; waitlist places unique; promotion exact |

**What was not verified:** real Gemini, real SMS (Twilio) and real SMTP delivery (only fakes and Mailpit-less console output were used), and the camera QR scan (headless browsers have no camera; the page and the manual path are tested, the server-side check is tested with real tokens).
