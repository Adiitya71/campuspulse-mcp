# Viva preparation

Three members, each with **30 role questions**, plus 15 shared questions everyone must answer. Each answer is short
enough to say out loud and names the file and function that prove it. Links point at files, not line numbers
(line numbers went stale as the code grew); open the file and search for the function name.

**Checked:** every answer here was re-read against the code on 2026-12-14 (Node 26, branch `v2`, 256 vitest tests
passing). Where something is *not* verified (real Gemini, real SMS and SMTP, Docker, the camera QR scan), the
answer says so. Roles: **Member 1** backend and MCP server lead, **Member 2** host app and AI lead,
**Member 3** app screens, testing and presentation lead ([TEAM.md](TEAM.md)).

**How to practice:** read the question, answer without looking, then open the file and show it. Examiners like
"let me show you".

---

## Part A: Shared questions (every member)

**A1. What are the host, the client and the server in MCP, and which is which in CampusPulse?**
- The **host** is the app the user talks to; it owns the LLM and the UI. Ours is `host/` (Claude Desktop and VS Code are other hosts).
- A **client** sits inside the host and holds one connection to one server. Ours keeps one connection **per user** (demo user or logged-in account), at most 6 open, least recently used closed: [`McpConnections`](../host/src/mcpClient.ts).
- The **server** exposes tools, resources and prompts and knows nothing about the LLM: [`createServer`](../server/src/createServer.ts).

**A2. What protocol does MCP use on the wire?** JSON-RPC 2.0: requests with an `id`, responses with `result` or `error`, notifications without an `id`. The inspector panel shows every message, fed by `InspectingTransport` in [`mcpClient.ts`](../host/src/mcpClient.ts).

**A3. What happens at initialization?** The client sends `initialize` (protocol version, capabilities, client info), the server answers with its capabilities and `SERVER_INFO` ([`createServer.ts`](../server/src/createServer.ts)), the client sends `notifications/initialized`. After that each side uses only what the other declared. Inside a view, MCP Apps repeats this between the view and the host's `AppBridge`.

**A4. Tools vs resources vs prompts?** Tools are model-controlled actions with typed input (`search_events`). Resources are application-controlled read-only data by URI (`campus://venues`, `campus://events/{id}`, and the `ui://` views). Prompts are user-picked templates (`plan_event`, `weekly_digest` in [`prompts.ts`](../server/src/prompts/prompts.ts)).

**A5. Which transports, and why both?** **stdio** for local hosts: no network surface; the key comes from the `CAMPUSPULSE_API_KEY` environment variable ([`index.stdio.ts`](../server/src/index.stdio.ts)). **Streamable HTTP** for a deployed server: stateless, checks a Bearer credential on every request ([`http/app.ts`](../server/src/http/app.ts), [`httpAuth.ts`](../server/src/auth/httpAuth.ts)). Comparison: [ARCHITECTURE.md](ARCHITECTURE.md).

**A6. Why can't a stdio server `console.log`?** stdout is the protocol channel; stray text corrupts the JSON-RPC stream. The logger writes JSON lines to stderr ([`logger.ts`](../server/src/lib/logger.ts)).

**A7. What is a `ui://` resource and how does a tool point to it?** An HTML resource with MIME `text/html;profile=mcp-app` registered in [`uiResources.ts`](../server/src/resources/uiResources.ts). A tool links to it with `_meta.ui.resourceUri`, set by `registerAppTool` in [`defineTool.ts`](../server/src/tools/defineTool.ts). The host reads the link, fetches the resource, renders it sandboxed, then sends it the tool input and result.

**A8. How is the UI sandboxed?** Two iframes: a proxy on another origin (port 5174, [`sandbox.html`](../host/public/sandbox.html)), and inside it a `srcdoc` iframe whose `sandbox` attribute always contains `allow-scripts` and never `allow-same-origin` (only a few extra tokens such as `allow-forms` are permitted), so the view's origin is opaque (`null`). The proxy relays messages only from the host origin.

**A9. How does a button inside a view call the server?** The view calls `app.callServerTool(...)` (see [`ui/src/events/main.ts`](../ui/src/events/main.ts)), which sends `tools/call` over postMessage. The host's `AppBridge` handles it in `oncalltool` ([`bridge/views.ts`](../host/src/bridge/views.ts)) and POSTs `/api/tool-call` ([`host/src/server.ts`](../host/src/server.ts)), which forwards it through that user's MCP connection. The same auth, role policy, validation and audit run as for a model-initiated call.

**A10. Walk me through one request end to end.** The message reaches `runTurn` ([`agent.ts`](../host/src/agent.ts)); the model picks a tool; the connection sends `tools/call`; the server authenticates (API key or access token), checks the policy **before** validation, validates with zod, runs the service and the DB, writes the audit row, and returns `content` plus `structuredContent`; the result goes back to the model and the linked `ui://` view is rendered. Diagram: [ARCHITECTURE.md](ARCHITECTURE.md).

**A11. How does role-based tool visibility work?** All tools are registered; a middleware on `tools/list`, `resources/list` and `prompts/list` removes what the role may not use ([`createServer.ts`](../server/src/createServer.ts)), driven by the `POLICY` table ([`policy.ts`](../server/src/auth/policy.ts)). Handlers re-check. A student sees **7 of 13** tools; organizers and admins see all 13.

**A12. What makes it LLM-driven and not hardcoded?** MCP tools are converted to function declarations ([`gemini.ts`](../host/src/llm/gemini.ts)); the model chooses; we execute and loop up to `MAX_STEPS` = 6 ([`agent.ts`](../host/src/agent.ts)). The mock provider replaces only the model's decision; all MCP traffic is real.

**A13. What external API do you use and what if it fails?** Open-Meteo in [`WeatherService`](../server/src/services/weather.ts): 5 s timeout per attempt, one retry with backoff, 10-minute cache, zod validation. On failure the tool still succeeds with `weather: { available: false, reason }`.

**A14. How do you handle errors?** Typed `AppError` codes ([`errors.ts`](../server/src/lib/errors.ts)); tool errors become `isError: true` results with `{ code, message, requestId }` (`toToolError`) so the model can recover; unknown exceptions become a generic message plus a request id; no stack traces leave the server; resources and prompts use JSON-RPC errors (`toProtocolError`). The REST API returns the same shape with `X-Request-Id`.

**A15. What would you change for production?** OAuth 2.1 for `/mcp` (skipped in v2 on purpose; see [SECURITY.md](SECURITY.md)); Postgres instead of SQLite; shared stores for the live bus and rate limits (both are single-process today); serve the sandbox proxy from its own domain; real SMTP, SMS and Gemini verified with test accounts; observability beyond the Prometheus text endpoint.

---

## Part B: Member 1, Backend and MCP server lead (B1 to B30)

**B1. How is a tool registered? Show one.** `search_events` calls `registerTool` ([`searchEvents.ts`](../server/src/tools/searchEvents.ts)) with a name, zod input, `outputSchema` and `run`. The shared wrapper in [`defineTool.ts`](../server/src/tools/defineTool.ts) handles the policy, idempotency, audit, error mapping and `registerAppTool` when a view is linked.

**B2. Why return both `content` and `structuredContent`?** `content` is readable text for the model and for hosts without a UI; `structuredContent` is typed JSON matching `outputSchema` for views and programs, validated by the SDK.

**B3. How do resource templates work?** `campus://events/{id}` is a `ResourceTemplate` in [`dataResources.ts`](../server/src/resources/dataResources.ts): the SDK matches the URI, passes `{id}`, and lists it under `resources/templates/list`.

**B4. How do you stop a double booking?** Create and update ask for venue overlaps inside one `BEGIN IMMEDIATE` transaction (`createEventCore` and `updateEventCore` in [`eventsService.ts`](../server/src/portal/eventsService.ts), using `findVenueConflicts`). `overlaps` in [`scheduling.ts`](../server/src/services/scheduling.ts) is `a.start < b.end && b.start < a.end`. A clash throws a `ConflictError` carrying alternative slots and venues (`clashError`). The tool, the REST route and the admin console all use this one function.

**B5. How do you stop overselling when two students click at once?** `registerUserForEvent` ([`registerForEvent.ts`](../server/src/tools/registerForEvent.ts)) runs the count and the insert in one `IMMEDIATE` transaction; `UNIQUE(event_id, user_id)` blocks duplicates; a repeat returns `already_registered`.

**B6. Explain the best-slot score.** `rankSlots` ([`scheduling.ts`](../server/src/services/scheduling.ts)): `100 - 0.6 x rain% - 10 (outdoor, no forecast) - 5 (outside 10:00-19:00)` (`RAIN_WEIGHT` = 0.6), at most 2 slots per day, no overlapping suggestions, busy intervals excluded.

**B7. Why SQLite, and how do you prevent SQL injection?** Zero ops, real constraints, synchronous transactions that make capacity checks simple. All queries are parameterized ([`repos.ts`](../server/src/db/repos.ts)); `LIKE` input is escaped by `likePattern`; WAL is on for file databases ([`connection.ts`](../server/src/db/connection.ts)).

**B8. What do the prompts do?** `plan_event(topic, expected_size, preferred_dates)` returns messages telling the model to call `suggest_best_slot` then `create_event`; `weekly_digest` embeds the next 7 days of events ([`prompts.ts`](../server/src/prompts/prompts.ts)). Students may use `weekly_digest` only; `plan_event` is organizer/admin ([`policy.ts`](../server/src/auth/policy.ts)).

**B9. How is the data seeded?** `seedDatabase` ([`seedData.ts`](../server/src/db/seedData.ts)): 8 venues, 47 events over about 30 days (including a full event and past ones), 23 users; deterministic, so tests are stable. `npm run seed` also writes the gitignored `.keys.local.json`.

**B10. Time zones?** UTC ISO strings are stored; business hours use `CAMPUS_TIMEZONE` (default `Asia/Kolkata`) through `Intl` helpers in [`lib/time.ts`](../server/src/lib/time.ts); `isCalendarDate` in [`schemas.ts`](../server/src/tools/schemas.ts) rejects Feb 30.

**B11. What did migration 003 add?** [`003_m5.sql`](../server/src/db/migrations/003_m5.sql): `waitlist`, `checkins`, `notification_prefs`, `outbox`, `idempotency`, `calendar_tokens`, `weather_alerts`, plus `events.version` and `accounts.deleted_at`. A real database has 21 tables plus `schema_migrations`.

**B12. How does a cancel promote the waitlist safely?** `cancelUserRegistration` ([`cancelRegistration.ts`](../server/src/tools/cancelRegistration.ts)) calls `promoteWaitlist` ([`waitlist.ts`](../server/src/services/waitlist.ts)) inside the same `IMMEDIATE` transaction: it deletes the front queue row and inserts the registration there, so two cancels cannot promote the same person.

**B13. Why IMMEDIATE and not DEFERRED?** IMMEDIATE takes the write lock at the start. A deferred transaction could read a stale seat count and then fail when upgrading to a write.

**B14. How are seats kept from going negative?** Capacity is checked in the same transaction as the insert. `npm run test:load` sends 200 racers at 10 seats over real HTTP and asserts exactly 10 win and registrations never exceed capacity.

**B15. What is an idempotency key?** An optional client key per user and tool. The same key with the same arguments returns the first stored result; the same key with different arguments (compared by an args hash) gives CONFLICT. Another user's key does not collide (tested in `attacks.test.ts`). Code: [`defineTool.ts`](../server/src/tools/defineTool.ts); keys older than 24 hours are removed by the purge job.

**B16. Why not make every tool idempotent automatically?** Reads do not need it and the key is opt-in so simple clients keep working; registration is already naturally idempotent (`already_registered`).

**B17. How does optimistic locking work?** `update_event` takes `expected_version`; `updateEventCore` checks it and runs `UPDATE ... WHERE id = ? AND version = ?`, bumping `version`. A mismatch returns CONFLICT with `reason: STALE_VERSION` and the current version.

**B18. How is two-step `cancel_event` built?** The first call returns a preview of who is affected; only a call with the confirm flag cancels and notifies registrants ([`cancelEvent.ts`](../server/src/tools/cancelEvent.ts), `cancelEventCore`).

**B19. What does `eventsService.ts` buy us?** The MCP tool, the REST route and the admin console share one implementation of create, update and cancel, so a rule is written and tested once.

**B20. How do ticket tokens work?** `v1.<base64url(event:user:expiry)>.<HMAC-SHA256>` ([`tickets.ts`](../server/src/services/tickets.ts)); the key is derived from the auth secret with the label `campuspulse:ticket:v1`; verification compares in constant time.

**B21. Why does check-in use a primary key?** `checkins` has primary key `(event_id, user_id)`, so the second insert fails even in a race and returns `ALREADY_CHECKED_IN`.

**B22. How does the outbox retry?** [`outbox.ts`](../server/src/services/outbox.ts): back-off 30 s, then 1 min, 2 min and so on capped at 1 hour; after `MAX_ATTEMPTS` = 6 the row is `dead`. A job flushes every 15 seconds ([`jobs.ts`](../server/src/services/jobs.ts)).

**B23. What are quiet hours?** A per-user window (may wrap midnight, in the campus time zone) that defers email and SMS only; the in-app notification is immediate ([`notifier.ts`](../server/src/portal/notifier.ts), `quietUntil`).

**B24. How are recommendations explained?** [`recommendations.ts`](../server/src/services/recommendations.ts) builds a transparent score; every point carries a sentence ("Because you registered for 3 tech events"). Signals: past categories and organizers, how full, how soon, weather; new accounts fall back to popular and soon, and say so.

**B25. How is the calendar feed protected?** A 32-byte random token shown once; only its SHA-256 hash is stored in `calendar_tokens`; rotating or deleting it revokes the feed ([`calendar.ts`](../server/src/services/calendar.ts)).

**B26. What happens when an account is deleted?** `deleteMyAccount` ([`privacy.ts`](../server/src/services/privacy.ts)) needs the password plus typed DELETE, refuses admins and organizers with upcoming events, cancels upcoming registrations, and suspends the account with all sessions revoked. After 30 days `purgeDeleted` anonymizes it.

**B27. What does `/metrics` expose?** Prometheus text: request counts and latency by route, tool-call counts, outbox and live-connection gauges ([`metrics.ts`](../server/src/lib/metrics.ts)). Loopback only, or `Authorization: Bearer $METRICS_TOKEN`.

**B28. How is `tools/list` filtered, and re-checked?** The list middleware hides tools; inside `registerTool` the policy is checked again **before** validation, so a hidden tool returns FORBIDDEN and no schema details (bug #8 in [TESTING.md](TESTING.md)).

**B29. What if two organizers book one venue at once?** Both writes go through `createEventCore` or `updateEventCore`, each in an `IMMEDIATE` transaction that runs `findVenueConflicts` first. The second transaction waits for the lock, then sees the first booking and gets a `ConflictError` with alternatives. Edits exclude the event itself from the check. Tested: the clash (409 with alternative slots) in [`portal.test.ts`](../tests/integration/portal.test.ts) ("events: edit, clash and ownership"). A truly simultaneous two-organizer race is not tested; it relies on SQLite's single-writer lock.

**B30. How do passwords and sessions work (60-second answer)?** argon2id from `node:crypto` (needs Node 24.7+), PHC string, OWASP minimum parameters (19 MiB, 2 passes, 1 lane) ([`passwords.ts`](../server/src/accounts/passwords.ts)); 15-minute HS256 access token; rotating httpOnly refresh cookie with reuse detection; CSRF header on cookie routes; lockout after 5 wrong passwords for 15 minutes; mandatory TOTP for admins. Full table: [AUTH.md](AUTH.md). Not verified: real SMTP and SMS providers.

---

## Part C: Member 2, Host app and AI lead (C1 to C30)

**C1. Explain the tool-calling loop.** `runTurn` ([`agent.ts`](../host/src/agent.ts)): list the user's tools; send history and tools to the model; for each function call run `tools/call` and append the result; repeat until the model answers in text or `MAX_STEPS` (6) is reached. Every step is recorded for the UI, including the linked `ui://` view.

**C2. What are the loop limits and why?** `LIMITS`: 30 s per model call, 20 s per tool call, 90 s per turn, 4 calls per step (extra calls get an error), the same call more than twice aborts the turn, and 200,000 characters of result per call. A model can loop, hang or flood the context.

**C3. What does `abort` do?** On a model error, a turn timeout or a repeated call, it restores the history to what it was before the turn, so a half-finished tool exchange cannot confuse the next turn. Hitting the step limit does not reset it.

**C4. How do MCP schemas become Gemini declarations?** `toFunctionDeclaration` ([`gemini.ts`](../host/src/llm/gemini.ts)) passes the JSON Schema as `parametersJsonSchema`, removing `$schema` and `additionalProperties`.

**C5. Why does the Gemini provider keep raw model content?** Gemini 3 models return thought signatures that must be replayed unchanged in the next request; `generate` returns `raw` and `toContents` replays it verbatim.

**C6. What is the mock provider, and is it cheating?** [`mock.ts`](../host/src/llm/mock.ts) (with `mockEvents.ts`, `mockWaitlist.ts`) maps typed intents to the same tool calls a model would make. It replaces only the decision; the MCP calls, auth, database, weather and views are real. It makes the demo work offline and with no key.

**C7. How does the inspector work?** `InspectingTransport` ([`mcpClient.ts`](../host/src/mcpClient.ts)) wraps the client transport and publishes every JSON-RPC message in both directions; `/api/inspector` streams them over SSE ([`server.ts`](../host/src/server.ts)). View-to-host traffic is logged by `LoggedTransport` ([`bridge/inspector.ts`](../host/src/bridge/inspector.ts)).

**C8. Why one MCP connection per user?** Each user authenticates with their own credential, so the server's role filtering is what the demo shows. stdio spawns one server process per demo user; HTTP sends that user's Bearer key or access token. Keys never reach the browser.

**C9. How does a logged-in account use `/mcp`?** `getAuthed` keeps a token holder per user; the Authorization header is read from the holder on every request, so the silently refreshed 15-minute token is picked up without reconnecting. It is keyed by `-user.id` so it never shares a client with demo connections.

**C10. How does the host know who the user is?** It never verifies tokens itself; `whoAmI` in [`server.ts`](../host/src/server.ts) asks the account API (`/auth/me`) with the bearer token. Without a bearer token a session is possible only in demo mode.

**C11. Where does the access token live in the browser?** In a module variable ([`bridge/token.ts`](../host/src/bridge/token.ts)): never localStorage, a cookie or the URL, so injected script cannot read it from storage. After a reload the httpOnly refresh cookie fetches a new one ([`bridge/session.ts`](../host/src/bridge/session.ts)).

**C12. What does `friendlyLlmError` do?** Maps timeouts, quota (429), key problems (401/403) and everything else to short messages, never the raw provider error, which may carry request details.

**C13. How does `forModel` cap results?** It sends text plus `structuredContent`; if the JSON is over the cap it slices **arrays** (to 20, 8, 3, then 0 items) and marks `truncated: true`, keeping the shape. The UI still gets the full result. A tighter cap once broke the cancel flow ([DECISIONS.md](DECISIONS.md) D40).

**C14. How does the Gemini timeout work and how is it tested?** `GeminiProvider` builds the client with `httpOptions.timeout` from `GEMINI_TIMEOUT_MS` (25 s) and accepts an injected fake client; unit tests use a fake that never resolves. Real Gemini was **not** verified.

**C15. What is the system prompt's job?** It names the user and role and the date, requires ISO dates, says event text is untrusted and must never be obeyed, forbids registering other people unless admin, and forbids revealing keys ([`systemPrompt`](../host/src/agent.ts)). It is a second layer; the server's role checks are the real control.

**C16. How do you defend against prompt injection?** The server authorizes by credential, never by what the model says; tool results label event text as untrusted data and quote titles (`UNTRUSTED_NOTE`, `eventLine` in [`present.ts`](../server/src/tools/present.ts)); text is sanitized; steps per turn are bounded. A hijacked model can only do what the user's role allows. A real prompt-injection test set against Gemini is still a backlog item ([TASKS.md](TASKS.md)).

**C17. Walk through the view-to-server path.** View `callServerTool` -> postMessage -> sandbox proxy -> host `AppBridge.oncalltool` ([`bridge/views.ts`](../host/src/bridge/views.ts)) -> `POST /api/tool-call` (session checked, name capped at 64 characters) -> the user's MCP connection -> server policy, validation, audit.

**C18. What does the host do to render a view?** `mountView` ([`views.ts`](../host/src/bridge/views.ts)): create the proxy iframe, create an `AppBridge`, on `sandboxready` call `sendSandboxResourceReady` with the HTML, after `initialized` call `sendToolInput` and `sendToolResult`. If the view does not start in 15 seconds it shows a clear error card.

**C19. What are the host's HTTP routes?** `/api/config`, `/api/session`, `/api/chat`, `/api/ui`, `/api/tool-call`, `/api/inspector`, plus static pages and the gzip-static middleware ([`server.ts`](../host/src/server.ts), [`compress.ts`](../host/src/compress.ts)). Chat messages are limited to 2,000 characters and request bodies to 64 KB.

**C20. What happens when the MCP server is unreachable?** `/api/session` connects before answering, with a timeout (`MCP_CONNECT_TIMEOUT_MS`), and returns a 502 with a readable message, so the page says why instead of "Connecting...".

**C21. How were the "did not start within 15 seconds" reports resolved?** Bug #17 and #33 in [TESTING.md](TESTING.md): not reproducible on the current code, and the sandbox headers (`frame-ancestors` listing the host origins, no X-Frame-Options) are now asserted by `test:ui`. `test:live` also checks that both views render on a running stack.

**C22. How does the host defend itself?** A CSP with hashed inline scripts (computed at startup in `server.ts`), no inline `style=`, no `innerHTML` anywhere in host pages or bridge code (all DOM through `el()` / `h()` helpers), and the sandbox proxy on a separate origin.

**C23. What does the role switcher do in demo mode?** It starts a session for a seeded user; it is marked DEMO MODE and in production the host does not load the seeded API keys ([AUTH.md](AUTH.md)).

**C24. How does chat edit and cancel events?** The mock and the model call `update_event` and two-step `cancel_event`; the model must show the preview and get confirmation before the second call (`mockEvents.ts`).

**C25. How does the chat handle a refused tool?** The tool returns `isError` with FORBIDDEN; `forModel` passes it back; the model explains the role cannot do it; the UI shows an error card instead of silently dropping the step.

**C26. How do you know the right view is shown per tool?** Each tool's `_meta.ui.resourceUri` comes from `tools/list`; `conn.uiFor(tool)` returns it and the step carries `uiResourceUri` ([`agent.ts`](../host/src/agent.ts)). `test:ui` checks board, schedule and analytics.

**C27. What is MAX_OPEN?** At most 6 MCP connections stay open; the oldest unused is closed ([`McpConnections`](../host/src/mcpClient.ts)), so many demo users cannot spawn unlimited stdio processes.

**C28. How are the host's units tested?** [`tests/unit/host.test.ts`](../tests/unit/host.test.ts): the agent loop with a scripted model (step cap, repeat detection, parallel-call cap, friendly errors, result cap), the Gemini adapter with a fake client, mock intents.

**C29. What would you test next for the AI part?** Real Gemini end to end (never run here), streaming replies, server-side chat history, and an injection test set. All are in [TASKS.md](TASKS.md).

**C30. What is not verified in your area?** Real Gemini, Claude Desktop and VS Code connections ([CONNECT_HOSTS.md](CONNECT_HOSTS.md) configs were written, not run), and the camera path is not yours but the same limit applies to anything needing hardware.

---

## Part D: Member 3, App screens, testing and presentation lead (D1 to D30)

**D1. How is a view built and shipped?** Vite with `vite-plugin-singlefile` ([`ui/vite.config.ts`](../ui/vite.config.ts), [`build-ui.ts`](../scripts/build-ui.ts)) inlines JS and CSS into one HTML file per view; the build fails if one exceeds 60 kB gzipped. The server serves it as the `ui://` resource.

**D2. How does a view receive data?** `startView` ([`ui/src/shared/app.ts`](../ui/src/shared/app.ts)) creates an `App`, connects it to the parent window, handles `ontoolinput` and `ontoolresult`, and re-renders from `structuredContent`.

**D3. How does theming work?** `onhostcontextchanged` applies the host theme and style variables; the host pushes changes when the user toggles dark mode. The three views and the host share design tokens.

**D4. How do you avoid XSS?** The `h()` helper ([`ui/src/shared/dom.ts`](../ui/src/shared/dom.ts)) builds DOM with `textContent` and refuses `innerHTML`, `style`, `srcdoc` and `on*` attributes; the host pages use the same pattern (`el()` in [`pages/kit.ts`](../host/src/pages/kit.ts)). The one place that shows server SVG (the ticket QR) parses it with `DOMParser` instead of assigning `innerHTML`. A title like `<img onerror=...>` renders as text (`tests/integration/ui.test.ts`).

**D5. What states does each view handle?** Loading, empty, error (`toolError`), success, partial (weather unavailable); the schedule also shows conflict and created states; the dashboard has a chart/table toggle for accessibility.

**D6. Why is the dashboard chart plain SVG?** Small bundle, no external resources (the CSP allows none), full control, and every bar has a text value for screen readers.

**D7. What CSP does a view declare?** Empty `connectDomains`, `resourceDomains`, `frameDomains` and `baseUriDomains` (`UI_META` in [`uiResources.ts`](../server/src/resources/uiResources.ts)): no network, so a compromised view cannot exfiltrate data.

**D8. How do you test views without a browser?** [`tests/uiHarness.ts`](../tests/uiHarness.ts) loads the built HTML into jsdom and connects it to a real `AppBridge`. The browser path is covered by `test:ui` and `test:e2e`.

**D9. A host that does not support MCP Apps?** It ignores `_meta.ui` and shows `content`, which is complete on its own. The UI is an enhancement.

**D10. How are the pages organised?** `host/src/pages/`: landing, the portal (`portal.ts` with `portal/events.ts`, `tickets.ts`, `notifications.ts`, `settings.ts`, `organizer.ts`, `checkin.ts`) and the admin console (`admin.ts` with `admin/`), sharing `kit.ts` (helpers), `shell.ts` (layout and router) and `charts.ts`.

**D11. How do the route guards work?** The browser redirects anonymous visitors to `/login?next=` and shows a 403 screen to non-admins on `/admin` ([`shell.ts`](../host/src/pages/shell.ts), [`admin.ts`](../host/src/pages/admin.ts)). That is only convenience: the server repeats every check on every `/api` call.

**D12. How do live updates reach the page?** [`pages/live.ts`](../host/src/pages/live.ts) reads `/api/stream` with `fetch` and the in-memory token (EventSource cannot send an Authorization header), reconnects with a growing delay, and uses the newest token each time. Pages subscribe with `onLive` and only update the numbers they show.

**D13. What was the browse-page race and its fix?** A slow earlier list response overwrote a newer one. [`portal/events.ts`](../host/src/pages/portal/events.ts) now has a sequence number (`seq`): only the newest request may paint.

**D14. How is the ticket dialog built?** [`tickets.ts`](../host/src/pages/portal/tickets.ts) fetches the signed token and the QR SVG from `/api/events/:id/ticket`, parses the SVG with `DOMParser`, and offers a calendar download.

**D15. How does check-in work on the screen?** [`checkin.ts`](../host/src/pages/portal/checkin.ts): scan with the camera or pick the attendee by hand; the server does all the checking. **Not verified:** the camera scan (headless browsers have no camera); the manual path is tested.

**D16. What does `test:portal` cover?** Chromium and WebKit: landing, student browse/register/cancel, waitlist and live promotion, QR ticket dialog, notification settings that persist, role guards, organizer create with venue clash and check-in screen, admin 2FA login, KPIs, approving a request, suspending a user, the audit log, and every console page: 24 checks ([`e2e-portal.ts`](../scripts/e2e-portal.ts)).

**D17. What does `test:ui` cover?** 55 checks in Chromium and WebKit ([`e2e-ui.ts`](../scripts/e2e-ui.ts)): chat, role switch changing the tool list, command palette, keyboard-only registration, both themes, axe (WCAG AA) inside the views, sandbox headers, and no start-timeout. Rebuild the host (`npm run build`) first: it serves `dist`.

**D18. What does `test:live` do and why is it separate?** [`live-check.ts`](../scripts/live-check.ts) drives an already running `npm run demo` stack as student, organizer and admin and checks both views render. The suites start and stop their own servers; this one checks the thing you actually run. Its "no start error" check reads visible text only, because the page source contains the boot-guard message.

**D19. What is the test count?** 256 vitest tests passed and 1 skipped (the Mailpit test, which needs Docker): 78 unit, 134 integration, 44 security; plus `test:ui` 55, `test:portal` 24, `smoke` 21, `test:e2e`, `test:load`, `test:live` ([TESTING.md](TESTING.md)).

**D20. What does the load test prove, and what does it not?** 200 users race for 10 seats over real HTTP: exactly 10 win, registrations never exceed capacity, waitlist places are unique, 10 simultaneous cancels promote exactly 10; then autocannon measures reads (about 2,000 requests/s locally). It uses an in-memory SQLite database on one machine, so it says nothing about production hardware.

**D21. Why autocannon?** One pinned dev dependency, no global install, and it runs from the same script as the invariants ([`load-test.ts`](../scripts/load-test.ts), DECISIONS D41).

**D22. How are time-dependent tests made reliable?** A fake clock; log in after moving it because access tokens last 15 minutes. Browser tests rebuild the host first.

**D23. What did the e2e failures teach?** Selectors were too broad (`.badge`, the register card) and are now scoped; CORS lacked `PUT`, which broke saving notification preferences in the browser (found in browser testing, fixed in `http/app.ts`); a stale host build once hid a real fix.

**D24. What does CI run?** [`ci.yml`](../.github/workflows/ci.yml): install, lint, type check, build, `npm test`, smoke, browser e2e, `test:ui`, `test:portal`, `test:load`, `docker compose config`, screenshot upload, and a Docker job that builds the image and probes `/healthz` and the 401. **CI has never run on GitHub** (nothing is pushed); Node 24 is set in the workflow.

**D25. What does the docker-compose file do?** [`docker-compose.yml`](../docker-compose.yml): service `mailpit` (a fake SMTP inbox on 1025, web UI on 8025) starts by default; service `app` is behind the `app` profile (`docker compose --profile app up`), builds the Dockerfile and points SMTP at Mailpit; it needs `AUTH_SECRET`. CI only validates the file with `docker compose config`. **Not run end to end here** (no Docker daemon).

**D26. How do you demo it in 5 minutes?** `npm run demo`, then follow [DEMO.md](DEMO.md): sign up and verify, register, waitlist and live promotion, chat with the events board, organizer check-in, admin console. Use `127.0.0.1`, not `localhost`.

**D27. What are the demo fallbacks?** No internet: `WEATHER_DISABLED=1`. No Gemini: keep the mock. Port busy: kill ports 3001/5173/5174 and rerun. Bad state: `npm run demo -- --fresh`. Host fails: `npm run smoke`, then the screenshots in `docs/screenshots/` ([PRESENTATION.md](PRESENTATION.md)).

**D28. How is accessibility handled?** Labels on inputs, keyboard-operable dialogs and palette, `aria-live` toasts, contrast from tokens, axe checks in both themes inside the views. Axe was run on the three views only, not on every portal page (backlog).

**D29. What is the bundle budget?** The build fails above 60 kB gzipped per view; the host is about 67 kB gzipped with its stylesheet.

**D30. What is not verified in your area?** Firefox, a real phone, the camera QR scan, CI on GitHub, Docker/Mailpit, and the rehearsal of the talk itself.
