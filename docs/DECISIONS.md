# Decisions

These are the non-obvious choices, why we made them, and what would change our mind. Each entry was
decided while building, without stopping to ask, as the brief required.

## D1. MCP TypeScript SDK v2 (split packages)

**Choice:**

| Package | Version |
|---|---|
| `@modelcontextprotocol/server` | 2.5.0 |
| `@modelcontextprotocol/client` | 2.5.0 |
| `@modelcontextprotocol/express` | 2.0.2 |
| `@modelcontextprotocol/node` | 2.1.2 |

**Why:**
- v2 is the current line.
- It gives us `serveStdio(factory)` and `createMcpHandler(factory)`, which build a server per connection
  or request with `authInfo`. That is exactly what per-user RBAC needs.
- It validates input through Standard Schema (zod v4), and ships `hostHeaderValidation` and
  `originValidation`.

**Cost:** fewer blog posts and examples than v1. We read the package type definitions instead.

## D2. ext-apps 2.0.4 works with SDK v2, so we use `registerAppTool`

**Question:** do the MCP Apps helpers (`@modelcontextprotocol/ext-apps`) work with SDK v2, or would we
have to write the `_meta` by hand?

**Result:** they work.
- `registerAppTool` and `registerAppResource` accept the v2 `McpServer`.
- `App` (view side) and `AppBridge` (host side) interoperate.
- `registerAppTool` writes both `_meta.ui.resourceUri` and the legacy `_meta["ui/resourceUri"]`, so
  older hosts also find the view.

**Verified by:** `tests/integration/ui.test.ts` (a real AppBridge and view in jsdom) and the browser e2e
test (a real Chromium with the double iframe).

## D3. Register every tool for every role, then filter the lists with middleware

**Alternative:** register only the allowed tools for each principal.

**Why we didn't:**
- We want a *uniform* `FORBIDDEN` answer when someone calls a tool they cannot see. Unregistered tools
  would give a different "tool not found" error, and the response would differ by role.
- It keeps one registration path that is easy to test.

**How:** `server.server.use(method, middleware)` on the four list methods removes entries the role may
not use ([`createServer.ts:55`](../server/src/createServer.ts#L55)). Handlers re-check the policy
anyway (defense in depth).

## D4. Authorize before validating input

The SDK validates input *before* calling the handler. A student who called `create_event` with bad
arguments would therefore get a detailed validation error that describes a tool they are not allowed
to see.

**Fix:** we wrap the schema (`withAuditOnInvalid`). When the role is not allowed, validation is skipped,
so the handler runs and returns `FORBIDDEN`. When the role is allowed, rejected input is audited as
`error:VALIDATION`. This was found by a security test (bug log entry 3 in [TESTING.md](TESTING.md)).

## D5. Stateless Streamable HTTP

**Choice:** there are no sessions. Every POST builds a server for the authenticated key, answers, and is
discarded.

**Why:**
- Our tools are request/response only: no server-initiated sampling and no long subscriptions.
- Stateless mode scales horizontally with no sticky sessions or shared session store.
- Auth is checked on every request.

**Revisit if:** we add resource subscriptions or progress notifications for long jobs.

## D6. SQLite via better-sqlite3

**Why:**
- No database server to run for the demo or the graders.
- Real SQL with foreign keys, `CHECK` constraints and indexes.
- Synchronous transactions (`BEGIN IMMEDIATE`) make the capacity check race-free.
- WAL mode handles concurrent reads.

**Limit:** a single node. Moving to Postgres means replacing the `Repos` class (all SQL lives there).

## D7. Run TypeScript with tsx; no compile step

**Choice:**
- The server and host run with `tsx`, both in development and in Docker (`node --import tsx`).
- `npm run build` bundles only what the browser needs (the views and the host bundle) and type-checks
  everything with `tsc --noEmit`.
- `tsx` is a runtime dependency, so `npm ci --omit=dev` still runs the server.

**Why:** there is no `dist/` to keep in sync, and stack traces point at the source. The start-up cost
(about 300 ms) does not matter here.

## D8. TypeScript 5.9, not 7

TypeScript 7 (the native port) was available. typescript-eslint did not support it at the time, so we
pinned 5.9.3 to keep lint and typecheck on the same compiler.

## D9. Our own API-key middleware instead of the SDK's `requireBearerAuth`

The SDK's bearer helper is designed around OAuth token verification and metadata. Our keys are opaque
and stored as hashes. A 20-line middleware ([`httpAuth.ts`](../server/src/auth/httpAuth.ts)) does the
following:
- Returns a generic 401 with `WWW-Authenticate: Bearer`.
- Resolves the key in constant time.
- Sets `req.auth` in the SDK's `AuthInfo` shape, so `createMcpHandler` passes it through.

Moving to OAuth means swapping this one file (see [SECURITY.md](SECURITY.md#oauth-20-the-production-path-not-implemented)).

## D10. Mock LLM provider as the default

A live demo must not depend on Wi-Fi or an API key. `MockProvider` maps intents (search, register,
details, best slot, analytics) to the **same** function calls a real model would make. Everything after
the model's decision is real: MCP calls, auth, DB and views.

Gemini (`@google/genai`, `gemini-3.5-flash-lite` by default) is one environment variable away, and it
uses the same `LlmProvider` interface. We replay the raw model content between steps, so Gemini's thought
signatures are preserved.

## D11. Playwright browsers stored inside `node_modules`

The brief forbids global installs. `PLAYWRIGHT_BROWSERS_PATH=0` makes Playwright put Chromium under
`node_modules/playwright-core/.local-browsers` instead of `~/Library/Caches`. The variable is set in the
npm script, because Playwright reads it at import time.

## D12. `WEATHER_DISABLED=1` in the smoke test

The smoke test must be deterministic and runnable offline (CI, demo laptops on bad Wi-Fi). By default
[`demoEnv.ts`](../scripts/lib/demoEnv.ts) sets `WEATHER_DISABLED=1`. Tools then report
`weather: {available: false}`, and the slot-ranking path for a missing forecast is exercised.
`SMOKE_LIVE_WEATHER=1 npm run smoke` runs the same checks against live Open-Meteo. Unit tests use a fake
`fetch` with fixed rain probabilities, so the ranking assertions do not depend on today's forecast.

## D13. Double-iframe sandbox on a second port

The MCP Apps spec recommends a sandbox proxy on a different origin. We serve
[`sandbox.html`](../host/public/sandbox.html) from port 5174. It renders the view in a `srcdoc` iframe
with `sandbox="allow-scripts"`, so the view has an opaque origin. This matches what production hosts
do, and the e2e test checks it.

## D14. Every time is Asia/Kolkata and is stored as UTC ISO strings

- Events are stored as UTC ISO-8601 strings, which sort correctly as plain text.
- Input may include an offset or be a date only.
- Business hours (07:00–23:00) and the slot search are computed in `CAMPUS_TIMEZONE` with `Intl`, so no
  date library is needed.
- Tool outputs include the `timezone` field, so models and views do not guess.

## D15. Slot ranking formula

`score = 100 − 0.6 × rain% − 10 (outdoor venue with no forecast) − 5 (outside 10:00–19:00)`

The rules:
- At most 2 slots per day, for variety.
- Suggestions never overlap each other.
- Slots that clash with existing events are excluded.

The formula is simple enough to explain in a viva and is tested in
[`scheduling.test.ts`](../tests/unit/scheduling.test.ts). Rain dominates for outdoor venues, which is
the point of the feature.

## D16. Weather service design

- 5 s timeout and 1 retry with backoff.
- Results cached for 10 minutes; failures cached for 60 s.
- Concurrent requests for the same key share one in-flight request.
- The response is validated with zod.

**Why:** a classroom demo with 20 students must not trigger Open-Meteo's rate limits, and an outage must
not take the demo down. The 60 s failure cache stops the server from retrying a dead API on every call.

## D17. Single-file views (vite-plugin-singlefile)

Each view is one self-contained HTML file of about 212 KiB, with JS and CSS inlined. The `ui://`
resource is that file. The CSP can then allow **no** network or external resources at all, which is the
strictest MCP Apps setting.

## D18. Fresh-clone check in a scratch directory

The M7 check copies the project, without `node_modules`, to a scratch directory and runs
`npm install && npm run build && npm test && npm run smoke` there.

## D19. `fsevents` install script denied

`fsevents` is a macOS-only optional dependency of Vite and Playwright that ships prebuilt binaries. It is
not needed for anything we run, so it is listed under `deny` in the npm `allowScripts` settings, and
installs run no unreviewed scripts.

## D20. The Docker image runs the TypeScript sources through tsx

This is the same code path as development (D7). The image is a multi-stage build: dependencies and view
bundles are built in the first stage, and the runtime stage has production dependencies only and runs as
the `node` user. `SEED_ON_START=1` seeds an empty volume on first start.

## D21. Host UI "unstyled, stuck on Connecting…, opens https://localhost" (Safari): root causes and fixes

**Diagnosis method.** I started the stack exactly as the README says (`npm run start:http` +
`MCP_TRANSPORT=http npm run start:host`) and probed it with `npm run diagnose` (Playwright, Chromium
and WebKit). The probe records every response with its headers, every failed or pending request,
every console message and every navigation.

**Verified facts:**
- The first version of the host sent helmet's default CSP, which contains `upgrade-insecure-requests`,
  plus an HSTS header. In WebKit, this made `/styles.css`, `/app.js` and `/api/*` load from
  `https://localhost:5173`, where nothing listens, and fail with TLS errors. That was reproduced, and it
  explains the first screenshot.
- After the first fix, the server sent neither header. **Clean** Chromium and WebKit profiles then
  loaded everything over http (0 failed or pending requests).
- The user's later report shows the **new** HTML ("Loading users…" is new markup), yet the CSS and
  script did not apply, and submitting the composer navigated to `https://localhost:5173/?`. So the
  browser was still upgrading `localhost`, from state outside this repository.

**Not verifiable from here:** I could not inspect the user's Safari profile. Reading its HSTS store
was denied, which is correct, since it is outside the project. HSTS received over plain http is
ignored by both engines; I tested this with a persistent profile. The two remaining explanations,
both consistent with every symptom:
1. **A stale host process.** `tsx` does not reload code. A host started before the fix keeps sending
   the old `upgrade-insecure-requests` header, while `express.static` serves the *new* files from disk.
   The result is new HTML whose assets and form submits are upgraded to https.
2. **A Safari HSTS entry for `localhost`.** Another local dev server that ran over https (for example
   an Angular `ng serve --ssl`) can leave one. It applies to every port.

**Root causes and fixes, per problem:**

| | Root cause | Fix |
|---|---|---|
| **A** Stuck on "Connecting…" / "Loading users…" | `app.js` never ran: it was fetched over https and failed. Nothing reported that, and the UI had no timeouts. A broken MCP connection was also only logged on the server. | `/api/session` now connects with the user's key **before** answering and returns the reason on failure (15 s timeout). Every API call has a client timeout. A red banner shows the reason and a Retry button. An inline, CSP-hashed boot check shows a banner if `styles.css` or `app.js` fails to load or never starts. |
| **B** Unstyled page | `styles.css` was fetched over https and failed. The serving itself was always correct (`text/css`, linked from `/styles.css`). | No upgrade or HSTS headers. `Cache-Control: no-store` on the page. Asset URLs are stamped with a build id (`/styles.css?v=…`), so a cached page can never be paired with new assets. |
| **C** Clicking opens `https://localhost:5173/?` | The composer was a `<form>`. With the script not running, Enter or Send submitted it natively as `GET /?`, and that navigation was upgraded to https. | No `<form>` (Enter and Send are handled in code). CSP `form-action 'none'`. **Local URLs default to `http://127.0.0.1`**: browsers never apply HSTS or automatic https upgrades to IP addresses. All origins come from `hostOrigins()` in `host/src/config.ts` (`PUBLIC_URL`, `SANDBOX_URL`, `HOST_BIND`, ports). https is used only when those are https, or when the page itself is https. The MCP server sends HSTS only with `TRUST_PROXY=1` (TLS in production). `npm run dev:all` refuses to start while an old process holds a port. |

**Found by the new browser test while fixing this:**
- Prettier had rewritten the sandbox placeholder's quotes, so every view failed to load. The replace is
  now quote-agnostic and fails fast if the placeholder is missing.
- The inspector replayed other sessions' traffic, and it was blank when every entry was filtered out.

See bugs 12–16 in [TESTING.md](TESTING.md).

## D22. Design system: one token file, OKLCH, `light-dark()`

All visual decisions live in [`ui/src/styles/tokens.css`](../ui/src/styles/tokens.css): a 12-step neutral
scale, one indigo→violet accent, semantic colours, five category colours, type, a 4px spacing grid, radii,
layered shadows and motion tokens. Colours use `light-dark()`, so a theme is a `color-scheme` and nothing
is duplicated. `[data-theme]` holds the user's choice (system, light, dark; persisted) and `[data-scheme]`
the effective one. Views run on another origin and cannot share the host's stylesheet, so the host resolves
the tokens to real colours and sends them as MCP Apps `styles.variables`; views map them back to the same
token names. The category palette comes from the dataviz reference (validated); a text label always
accompanies a colour, so the lighter light-mode steps are still WCAG-readable.

## D23. Zod's JSON-Schema converter is stubbed in the view bundles only

The MCP App SDK imports zod, and zod's `schemas.js` pulls in its JSON-Schema converter, about 5.5 kB
gzipped that a view never calls. Each view must stay under 60 kB gzipped, so the `ui` build replaces that
module with a stub whose exports are generated from zod's own source (no missing-export warnings).
`scripts/build-ui.ts` fails the build if any view exceeds the budget. The server and host are untouched.

## D24. `cancel_registration`, and attendees are not public

A registration flow needs an undo, so there is a seventh tool. It is available to every role, but only
for yourself unless you are an admin; it is idempotent (`not_registered` on a repeat), runs in an
immediate transaction like registration, and is refused once the event has started. The event detail view
shows who registered, which is personal data: the server sends `attendees` only to admins and the event's
own organizer, so the rule holds for any host, not just our UI. `search_events` also returns
`registered_by_me` so a view can show the right button without a second call.

## D25. The host compresses its own assets; no dependency added

Lighthouse showed mobile performance 90 because `app.js` (248 kB) went over the wire uncompressed. A
small middleware ([`compress.ts`](../host/src/compress.ts)) gzips HTML, JS, CSS and source maps with
`node:zlib`, caches by file mtime, refuses path traversal and never touches streams (SSE) or woff2. The
bundle is also built as a plain entry instead of Vite library mode, because library mode leaves ES output
unminified. Result: 67 kB gzipped, mobile 99. Stamped (`?v=`) assets are immutable; fonts cache for a week.

## D26. Screenshots are shot at 1× device scale

At 2× Playwright's bundled headless Chromium sizes cross-origin iframes at half width, so the view looks
cramped. Real Chrome and WebKit measure correctly (checked), so it is a tooling quirk and not an app bug.
All images are 1× so they are reproducible on any machine, with reduced motion on so animations are
already at rest.

## D27. How the redesign was verified, and what the first pass got wrong

Lighthouse audits the host page only; the views live in a cross-origin sandboxed iframe it cannot enter,
and its "dark" runs turned out to be light (the Chrome flag does nothing). Both gaps hid real defects:
two contrast failures, invalid ARIA, and an eval probe blocked by our CSP. The gate now seeds the app's
own theme setting for dark runs, `test:ui` runs axe (WCAG AA) inside the views in both themes, and it
asks Chromium for its CSP issues. Still not checked: a physical retina display, and Safari on macOS (WebKit
under Playwright stands in for it).

## D28. `my_registrations`: no parameters, one personal list

"What am I registered for?" is its own tool and not a filter on `search_events`, because the safe shape is
a tool that cannot be pointed at someone else: it has no arguments, so the user is always the principal
behind the API key (tested with a forged `user_id`). It reuses the events view in a "my events" mode
(`scope: "mine"` in the result), so there is no fourth view bundle. Cancelling there waits for the server
and reloads the list instead of flipping optimistically, because the row must disappear. Known limit:
host shortcuts (⌘K and the single keys) do not fire while keyboard focus is inside a view's iframe.

# Version 2 decisions (M1 to M6)

## D29. Node 24.7 or newer, and why the Dockerfile and CI changed

Password hashing uses Node's built-in `crypto.argon2` (D30), which exists from Node 24.7. The Dockerfile and the CI
workflow still said Node 22, so both would have failed at the first login test, and nothing had caught it because
the local machine runs a newer Node. `engines` is now `>=24.7`, the Docker image and CI use Node 24, and there is
an `.nvmrc`. Lesson: pin the runtime in the same place the code depends on it.

## D30. argon2id from `node:crypto`, not an npm package

A native add-on needs a compiler on every machine and in Docker. The built-in has no install step. Parameters are
the OWASP minimum for argon2id (19 MiB, 2 passes, 1 lane) and the result is a PHC string, so they can be raised
later without a migration. Cost: Node 24.7+ is required (D29).

## D31. Bearer-only `/api`, cookies only for refresh

The portal API never reads cookies, so a cross-site form cannot act as the user: there is no ambient credential
to forge. The only cookie is the httpOnly refresh token, used by `/auth/refresh` and `/auth/logout`, which also
need an allowed Origin and an HMAC CSRF header. Cost: the page must hold the 15-minute access token in memory and
refresh on reload.

## D32. Skip M2 (OAuth for `/mcp`)

By decision of the project owner, `/mcp` keeps accepting API keys and signed access tokens. OAuth 2.1 is described
in SECURITY.md as the production path but is not built; every test that uses keys still passes.

## D33. One service layer for tools, REST and the console

`eventsService.ts`, `waitlist.ts` and `tickets.ts` are the only places that create, cancel, promote or check in.
The MCP tool, the portal route and the admin console call them. This is why a rule (a venue clash, a seat limit,
an ownership check) is written once and tested once. Cost: routes are thin and logic sits one file away.

## D34. Waitlist promotion inside the cancel transaction

When a seat frees up, the first waitlisted student is promoted in the same `BEGIN IMMEDIATE` transaction. A
separate "promote later" job would leave a gap in which a new registrant could take the seat, or two cancellations
could promote the same person. The load test (200 racers, 10 seats) and the tests check this.

## D35. Signed tickets instead of a lookup code

A ticket is `v1.<event:user:expiry>.<HMAC>` under a key derived from the auth secret with a domain label. The scanner
does not need the database to know the ticket is genuine, but it still checks that the registration exists, because a
cancelled registration must not get in. Double scans are stopped by a primary key, not by application code.

## D36. Outbox with retry, and quiet hours that defer only email and SMS

Sending mail inside a request makes the request as slow and as fragile as the mail server. Messages are written to a
table and sent by a job with back-off (30 s doubling to 1 h, 6 attempts, then `dead`). Quiet hours defer email and
SMS only; the in-app notification is always immediate because it is just a row.

## D37. Idempotency keys and optimistic locking are opt-in

`idempotency_key` on write tools makes a retried call safe: same key and arguments return the first result; the
same key with different arguments is refused. `expected_version` on `update_event` stops two editors overwriting
each other. Both are optional so simple clients keep working.

## D38. Server-sent events over `fetch`, not `EventSource`

`EventSource` cannot send an Authorization header, and putting a token in the URL leaks it into logs. The page
streams `/api/stream` with `fetch` and a bearer header and reconnects with back-off. Each subscriber receives only
what that user may see.

## D39. Soft delete, then purge after 30 days

Deleting an account suspends it at once and revokes sessions, but keeps rows for 30 days so a mistake can be
undone. A job then anonymizes what is left and keeps a "Deleted user" row so counts and foreign keys stay valid.
Admins cannot delete themselves, and organizers with upcoming events must cancel them first.

## D40. Agent loop limits, and the result-size lesson

The chat loop has hard limits: 30 s per model call, 20 s per tool, 90 s per turn, 4 calls per step, and a call
repeated twice is stopped. Results sent back to the model are capped at 200,000 characters by slicing arrays, not
strings. An earlier cap of 8,000 and then 40,000 broke the browser "cancel in My events" flow; the root cause was
never found, so the cap was raised and the host is rebuilt before browser tests (a stale build was a second cause).

## D41. Load test with autocannon, in the same script as the race

`npm run test:load` first proves the invariant (exactly 10 of 200 racers get a seat, seats never go below zero, the
waitlist and promotion are exact) over real HTTP, then measures read throughput. One pinned dev dependency, no global
tool. It runs on one local machine with SQLite; it says nothing about production hardware.

## D42. A live check separate from the suites

The test suites start their own servers and stop them. `npm run test:live` drives an already running stack
(`npm run demo`) through the real pages as student, organizer and admin and checks both `ui://` views render. Its
"no start error" check reads visible text only, because the page source also contains the boot-guard message.
