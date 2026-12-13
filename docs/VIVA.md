# Viva preparation

Each answer is short enough to say out loud, and points at the code that proves it. Links are
`file:line` in this repository. If you change a file, re-check the line numbers. `npm run lint` does not
catch stale ones.

**How to practice:** read the question, answer without looking, then open the linked line and explain
it on screen. Examiners like "let me show you", followed by the actual code.

---

## Part A: Shared questions (every member must answer these)

**A1. What are the host, the client and the server in MCP, and which is which in CampusPulse?**
- The **host** is the application the user talks to. It owns the LLM and the UI. Ours is the web host
  in `host/`; Claude Desktop and VS Code are other hosts.
- A **client** lives inside the host and holds one connection to one server. We keep one client per role
  in [`McpConnections`](../host/src/mcpClient.ts#L113).
- The **server** exposes tools, resources and prompts. It knows nothing about the LLM. Ours is built in
  [`createServer`](../server/src/createServer.ts#L78).

**A2. What protocol does MCP use on the wire?**
JSON-RPC 2.0: requests with `id`, responses with `result` or `error`, and notifications without `id`.
You can see every message live in the inspector panel, which is fed by
[`InspectingTransport`](../host/src/mcpClient.ts#L34).

**A3. What happens during initialization? What is capability negotiation?**
1. The client sends `initialize` with its protocol version, capabilities and `clientInfo`.
2. The server answers with its capabilities (`tools`, `resources`, `prompts`) and `serverInfo`
   ([`SERVER_INFO`](../server/src/createServer.ts#L15)).
3. The client sends `notifications/initialized`.

After that, each side only uses features the other side declared. MCP Apps negotiates again inside the
iframe: the view sends `ui/initialize` to the AppBridge.

**A4. Tools vs resources vs prompts?**

| Primitive | Controlled by | Examples |
|---|---|---|
| **Tools** | the model | Actions or queries with typed input: `search_events`, `create_event` |
| **Resources** | the application | Read-only data addressed by URI: `campus://venues`, `campus://events/{id}`, and the `ui://` views |
| **Prompts** | the user | Reusable templates the user picks: `plan_event`, `weekly_digest` ([`prompts.ts:19`](../server/src/prompts/prompts.ts#L19)) |

**A5. Which transports do you support, and why both?**
- **stdio** is for local hosts (Claude Desktop, VS Code, Inspector, and our host's default). There is no
  network surface, and the key is checked once at startup ([`index.stdio.ts:18`](../server/src/index.stdio.ts#L18)).
- **Streamable HTTP** is for a deployed, shared server. It runs stateless and checks a Bearer key on
  every request ([`app.ts:89`](../server/src/http/app.ts#L89)).

The comparison table is in [ARCHITECTURE.md](ARCHITECTURE.md#transports-stdio-vs-streamable-http).

**A6. Why can't a stdio server print logs with `console.log`?**
stdout *is* the protocol channel, so any stray text corrupts the JSON-RPC stream. Our logger writes JSON
lines to stderr ([`logger.ts:13`](../server/src/lib/logger.ts#L13)).

**A7. What is a `ui://` resource, and how does a tool point to it?**
- It is an HTML resource with MIME type `text/html;profile=mcp-app`
  ([`uiResources.ts:50`](../server/src/resources/uiResources.ts#L50)).
- A tool links to it with `_meta.ui.resourceUri`, which `registerAppTool` sets
  ([`defineTool.ts:135`](../server/src/tools/defineTool.ts#L135)).
- The host reads the link, fetches the resource, renders it sandboxed, and then sends it the tool's input
  and result.

**A8. How is the UI sandboxed?** There are two iframes:
1. A proxy on a different origin, port 5174 ([`sandbox.html`](../host/public/sandbox.html)).
2. Inside it, a `srcdoc` iframe with `sandbox="allow-scripts"` and no `allow-same-origin`
   ([`sandbox.html:91`](../host/public/sandbox.html#L91)).

The view's origin is `null`, so it cannot touch the host's DOM, cookies or storage. It can only send
postMessage JSON-RPC, and the proxy checks message origins ([`sandbox.html:99`](../host/public/sandbox.html#L99)).

**A9. How does a button inside the view call the server?**
- The view calls `app.callServerTool(...)` ([`events/main.ts:109`](../ui/src/events/main.ts#L109)). That
  sends `tools/call` over postMessage.
- The host's AppBridge receives it in `oncalltool` ([`web.ts:199`](../host/src/bridge/web.ts#L199)) and
  POSTs to `/api/tool-call`.
- The host server forwards it through that role's MCP client ([`server.ts:151`](../host/src/server.ts#L151)).
- The same auth, policy, validation and audit run as for a model-initiated call.

**A10. Walk me through one request end to end.** Use the sequence diagram in
[ARCHITECTURE.md](ARCHITECTURE.md#one-full-flow-sequence):
1. The user's message reaches [`runTurn`](../host/src/agent.ts#L50).
2. The LLM picks a tool, and the client sends `tools/call`.
3. On the server: auth, then the policy check ([`defineTool.ts:104`](../server/src/tools/defineTool.ts#L104)),
   zod validation, the DB, and the weather API.
4. The result goes back to the LLM, and the UI resource is rendered.

**A11. How does role-based tool visibility work?** All tools are registered. A middleware on the `*/list`
methods removes what the role may not use ([`createServer.ts:55`](../server/src/createServer.ts#L55)),
based on [`POLICY`](../server/src/auth/policy.ts#L11). Handlers also re-check. A student sees 5 tools; an
organizer sees 6.

**A12. What makes the LLM part "LLM-driven tool use" and not hardcoded?**
- MCP tools are converted to function declarations ([`gemini.ts:5`](../host/src/llm/gemini.ts#L5)). The
  model chooses which to call.
- We execute the calls and loop up to `MAX_STEPS` ([`agent.ts:5`](../host/src/agent.ts#L5)).
- The mock provider only replaces the model's decision. All MCP traffic is real.

**A13. What external API do you use, and what if it fails?** Open-Meteo, in
[`WeatherService`](../server/src/services/weather.ts#L59):
- 5 s timeout ([`:120`](../server/src/services/weather.ts#L120)).
- 1 retry with backoff ([`:118`](../server/src/services/weather.ts#L118)).
- 10-minute cache ([`:133`](../server/src/services/weather.ts#L133)).
- zod validation ([`:19`](../server/src/services/weather.ts#L19)).

On failure the tool still succeeds and returns `weather: {available: false, reason}`.

**A14. How do you handle errors?**
- Typed [`AppError`](../server/src/lib/errors.ts#L9) codes.
- Tool errors become `isError: true` results with a structured `{code, message, requestId}`
  ([`toToolError`](../server/src/lib/errors.ts#L56)), so the model can recover.
- Unknown exceptions become a generic message plus a request id. No stack traces leave the server.
- Resource and prompt errors become JSON-RPC errors ([`toProtocolError`](../server/src/lib/errors.ts#L80)).

**A15. What would you change for production?**
- Replace API keys with OAuth 2.1 (see [SECURITY.md](SECURITY.md#oauth-20-the-production-path-not-implemented)).
- Move SQLite to Postgres.
- Use a shared rate-limit store.
- Serve the sandbox proxy from its own domain.
- Add a "book this slot" button in the schedule view.
- Add observability (OpenTelemetry).

---

## Part B: Member 1, MCP Server and Data

**B1. How is a tool registered? Show one end to end.**
`search_events` calls [`registerTool`](../server/src/tools/searchEvents.ts#L48) with a name, a zod input
schema, an `outputSchema` and `run`. The shared wrapper is [`defineTool.ts:78`](../server/src/tools/defineTool.ts#L78).
It handles the policy, auditing, error mapping, and `registerAppTool` when a view is linked.

**B2. Why return both `content` and `structuredContent`?**
- `content` is human-readable text for the model and for hosts without a UI.
- `structuredContent` is typed JSON that matches `outputSchema`. Views and programs consume it, and the
  SDK validates it.

**B3. How do resource templates work?** `campus://events/{id}` is a
[`ResourceTemplate`](../server/src/resources/dataResources.ts#L60). The SDK matches the URI, passes `{id}`
to the handler, and lists it under `resources/templates/list`.

**B4. How do you stop a double booking?** `create_event` asks for overlaps at that venue
([`createEvent.ts:77`](../server/src/tools/createEvent.ts#L77)), using
[`overlaps`](../server/src/services/scheduling.ts#L13): `a.start < b.end && b.start < a.end`. A clash throws
a [`ConflictError`](../server/src/tools/createEvent.ts#L110) that carries alternative slots and venues.

**B5. How do you stop overselling capacity when two students click at once?**
- Registration runs in `BEGIN IMMEDIATE` ([`registerForEvent.ts:54`](../server/src/tools/registerForEvent.ts#L54)),
  so the count and the insert are atomic.
- `UNIQUE(event_id,user_id)` in the [schema](../server/src/db/schema.ts#L9) blocks duplicates.
- A repeat registration returns `already_registered`, so the call is idempotent.

**B6. Explain the best-slot score.**
[`rankSlots`](../server/src/services/scheduling.ts#L67) computes
`100 − 0.6×rain% − 10 (outdoor, no forecast) − 5 (outside 10–19h)`.
- At most 2 slots per day.
- No overlapping suggestions.
- Busy intervals are excluded.

Weight: [`RAIN_WEIGHT`](../server/src/services/scheduling.ts#L51).

**B7. Why SQLite, and how do you prevent SQL injection?**
- SQLite has zero ops and real constraints, and synchronous transactions make capacity checks easy.
- Every query is parameterized ([`repos.ts`](../server/src/db/repos.ts)).
- `LIKE` input is escaped ([`likePattern`](../server/src/db/repos.ts#L25)).
- WAL mode is enabled ([`connection.ts:16`](../server/src/db/connection.ts#L16)).

**B8. What do the prompts do?** `plan_event(topic, expected_size, preferred_dates)` produces messages that
tell the model to call `suggest_best_slot` and then `create_event`
([`prompts.ts:19`](../server/src/prompts/prompts.ts#L19)). `weekly_digest` embeds the next 7 days of
events ([`:59`](../server/src/prompts/prompts.ts#L59)).

**B9. How is the data seeded, and is it realistic?**
[`seedDatabase`](../server/src/db/seedData.ts#L239) creates:
- 8 venues (indoor and outdoor) at the real campus coordinates.
- 47 events across 5 categories over the next 30 days, including a full event and past events.
- 23 users.

It is deterministic (seeded RNG), so the tests are stable.

**B10. How do you handle time zones?** UTC ISO strings are stored. Input may be a date or a date-time
with an offset. Business hours are computed in `Asia/Kolkata` with `Intl` helpers in
[`lib/time.ts`](../server/src/lib/time.ts). Calendar dates are validated
([`isCalendarDate`](../server/src/tools/schemas.ts#L11)), so Feb 30 is rejected.

---

## Part C: Member 2, UI and MCP Apps

**C1. How is a view built and shipped?** Vite with `vite-plugin-singlefile`
([`ui/vite.config.ts:3`](../ui/vite.config.ts#L3)) inlines the JS and CSS into one HTML file per view
([`build-ui.ts`](../scripts/build-ui.ts)). The server serves that file as the `ui://` resource.

**C2. How does a view receive data?**
- [`startView`](../ui/src/shared/app.ts#L29) creates an `App` and connects it to the parent window.
- It handles `ontoolinput` and `ontoolresult` ([`:32`](../ui/src/shared/app.ts#L32)) and re-renders from
  `structuredContent`.

**C3. How does theming work?** `onhostcontextchanged` ([`app.ts:33`](../ui/src/shared/app.ts#L33)) applies
the host's theme and style variables (`applyDocumentTheme`, `applyHostStyleVariables`). The host pushes
changes with `setHostContext` when the user toggles dark mode.

**C4. How do you avoid XSS when rendering event titles?**
- All DOM is built with [`h()`](../ui/src/shared/dom.ts#L8), which uses `textContent` and refuses
  `innerHTML` and `on*` attributes.
- A title like `<img onerror=…>` renders as text. This is tested in `tests/integration/ui.test.ts`.

**C5. What states does each view handle?** Loading, empty, error (from `isError` results, via
[`toolError`](../ui/src/shared/app.ts#L45)), success, and partial (weather unavailable). The schedule
view also shows conflict and "created" states, and the dashboard has a chart/table toggle for
accessibility.

**C6. Why is the dashboard chart SVG and not a chart library?** It keeps the bundle small, needs no
external resources (the CSP allows none), and is fully under our control. It is built with the `s()`
SVG builder ([`dashboard/main.ts:62`](../ui/src/dashboard/main.ts#L62)), and every bar has a text value
for screen readers.

**C7. What CSP does a view declare, and why?** Empty `connectDomains`, `resourceDomains`, `frameDomains`
and `baseUriDomains` ([`UI_META`](../server/src/resources/uiResources.ts#L18)). Views are self-contained,
so they need no network, and a compromised view cannot exfiltrate data.

**C8. What does the host do to render a view?** In [`mountView`](../host/src/bridge/web.ts#L173):
1. Create the proxy iframe.
2. Create an [`AppBridge`](../host/src/bridge/web.ts#L183).
3. On `sandboxready`, send the HTML with `sendSandboxResourceReady`
   ([`:219`](../host/src/bridge/web.ts#L219)).
4. After `initialized`, call `sendToolInput` and `sendToolResult` ([`:226`](../host/src/bridge/web.ts#L226)).

**C9. How do you test views without a browser?** [`tests/uiHarness.ts`](../tests/uiHarness.ts) loads the
built HTML into jsdom and connects it to a real `AppBridge`
([`:90`](../tests/uiHarness.ts#L90)). The real browser path is covered by the Playwright e2e test.

**C10. What happens with a host that does not support MCP Apps?** It ignores `_meta.ui` and shows the
`content` text, which is complete on its own (the list, conflicts, slots). The UI is an enhancement, not a
requirement.

---

## Part D: Member 3, Security, Auth and Deployment

**D1. How are API keys generated and stored?**
- `cp_live_` + 32 random bytes in base64url ([`apiKeys.ts:7`](../server/src/auth/apiKeys.ts#L7)).
- Only the SHA-256 hash is stored ([`:15`](../server/src/auth/apiKeys.ts#L15)).
- Plain keys are written once to the gitignored `.keys.local.json`.

**D2. Why `timingSafeEqual`, and why scan all users?**
- A normal `===` stops at the first differing byte, so response time leaks how much matched.
  [`timingSafeEqual`](../server/src/auth/apiKeys.ts#L24) compares in constant time.
- [`resolveApiKey`](../server/src/auth/principal.ts#L18) checks every user, so timing does not reveal
  which user matched.

**D3. What does a request without a key get?** `401 {"error":"unauthorized"}` with
`WWW-Authenticate: Bearer` ([`httpAuth.ts:19`](../server/src/auth/httpAuth.ts#L19)). A wrong key gets the
same response, so it cannot be used to discover which users exist.

**D4. A student calls `create_event` directly with bad arguments. What happens, and why?**
They get `FORBIDDEN`, not a validation error. The SDK validates before the handler, so we wrap the
schema: when the role is not allowed, validation is skipped ([`defineTool.ts:60`](../server/src/tools/defineTool.ts#L60))
and the handler returns `FORBIDDEN`. Otherwise the error would leak the schema of a hidden tool. This was
bug 8 in the [bug log](TESTING.md).

**D5. List the HTTP hardening, in order.**
1. helmet ([`app.ts:32`](../server/src/http/app.ts#L32)).
2. `/healthz` ([`:36`](../server/src/http/app.ts#L36)).
3. Host check, against DNS rebinding ([`:44`](../server/src/http/app.ts#L44)).
4. Origin check ([`:46`](../server/src/http/app.ts#L46)).
5. CORS allow-list.
6. 64 KB body limit ([`:63`](../server/src/http/app.ts#L63)).
7. Rate limit per key or IP ([`:67`](../server/src/http/app.ts#L67)).
8. Auth.
9. MCP handler ([`:95`](../server/src/http/app.ts#L95)).

**D6. Why is `/healthz` before the Host check?** Platform probes and the Docker `HEALTHCHECK` call it
through `127.0.0.1` or an internal hostname. Behind the Host check they would get 403 and the container
would be marked unhealthy. It returns no data, so DNS rebinding is not a concern. This was bug 10, and it
has a regression test.

**D7. How do you defend against prompt injection?**
- The server authorizes by key, never by what the model says.
- Data is labeled as untrusted ([`UNTRUSTED_NOTE`](../server/src/tools/present.ts#L43)) and titles are
  JSON-quoted ([`eventLine`](../server/src/tools/present.ts#L37)).
- The system prompt contains rules ([`agent.ts:22`](../host/src/agent.ts#L22)).
- Text is sanitized ([`sanitizeText`](../server/src/lib/text.ts#L6)).
- Steps per turn are bounded.

Even a hijacked model can only do what the user's role allows.

**D8. What goes into the audit log, and how are secrets kept out?** Each call records the timestamp,
user, tool, arguments and outcome ([`writeAudit`](../server/src/lib/audit.ts#L23)). Arguments go through
[`redact`](../server/src/lib/audit.ts#L8), which replaces key, token, secret and password fields, and are
capped at 4000 characters. Audit writes never throw.

**D9. How is the server deployed?**
- A multi-stage [`Dockerfile`](../Dockerfile): non-root, `HEALTHCHECK` ([`:32`](../Dockerfile#L32)), and
  `SEED_ON_START` for the first run.
- [DEPLOY.md](DEPLOY.md) has the Render and Fly.io steps.
- Required settings: `ALLOWED_HOSTS` set to the public hostname, `TRUST_PROXY=1`, and a volume for
  `/app/data`.

**D10. How would you move to OAuth?** The server becomes an OAuth 2.1 resource server:
1. Protected Resource Metadata at `/.well-known/oauth-protected-resource`.
2. Campus SSO as the authorization server.
3. PKCE.
4. Audience-checked JWTs.

Only `apiKeyAuth` changes. [`principalFromAuthInfo`](../server/src/auth/principal.ts#L36) and everything
after it stay the same.

---

## Part E: Member 4, Host, LLM and Testing

**E1. Explain the tool-calling loop.** In [`runTurn`](../host/src/agent.ts#L50):
1. List the role's tools.
2. Send history and tools to the LLM.
3. For each function call, run `tools/call` and append the result.
4. Repeat until the model answers in text, or `MAX_STEPS` = 6 is reached.

Each step is recorded for the UI, including any linked `ui://` view.

**E2. How do MCP tool schemas become Gemini function declarations?**
[`toFunctionDeclaration`](../host/src/llm/gemini.ts#L5) passes the JSON Schema through as
`parametersJsonSchema`, stripping `$schema` and `additionalProperties`.

**E3. Why does the Gemini provider keep the raw model content?** Gemini 3 models return thought
signatures. They must be replayed unchanged in the next request, or multi-step tool calling fails.
[`GeminiProvider`](../host/src/llm/gemini.ts#L46) stores the raw content per turn.

**E4. What is the mock provider, and is it cheating?** [`MockProvider`](../host/src/llm/mock.ts#L13)
maps intents to the same tool calls a model would make. It replaces *only* the model's decision. The MCP
calls, auth, DB, weather and views are all real. It exists so the demo works without a key or internet
access, and it is also what CI uses.

**E5. How does the inspector panel work?**
[`InspectingTransport`](../host/src/mcpClient.ts#L34) wraps the client transport and publishes every
JSON-RPC message, in both directions, to a bus. `/api/inspector` streams the bus over SSE
([`server.ts:170`](../host/src/server.ts#L170)). Bridge (postMessage) traffic is logged by
[`LoggedTransport`](../host/src/bridge/web.ts#L135).

**E6. Why one MCP client per role?** Each role authenticates with its own key, so the server's role
filtering and checks are what the demo shows. In stdio mode each role is a separate process
([`mcpClient.ts:142`](../host/src/mcpClient.ts#L142)); in HTTP mode each is a Bearer key
([`:139`](../host/src/mcpClient.ts#L139)). Keys never reach the browser.

**E7. How are tools tested?** Integration tests connect a real MCP `Client` to the real server over
`InMemoryTransport.createLinkedPair()`, with a fresh seeded DB and a fake `fetch`
([`helpers.ts:41`](../tests/helpers.ts#L41)). There is no mocking inside the server.

**E8. What is the test pyramid here?**

| Layer | Count | What it covers |
|---|---|---|
| Unit | 39 | Scheduling, weather client, policy, keys, errors, host loop |
| Integration | 39 | Tools, resources, prompts, and UI in jsdom |
| Security | 23 | HTTP auth, RBAC, hardening, injection, secrets |
| Smoke | 21 checks | Real processes over stdio and HTTP |
| Browser e2e | 9 steps | Real Chromium |

Totals and the key-case table are in [TESTING.md](TESTING.md).

**E9. Tell me about a bug your tests found.** Pick one from the bug log:
- Feb 30 accepted as a date.
- Overlapping slot suggestions.
- A hidden-tool validation leak.
- `/healthz` behind the Host check.

For each, describe the symptom, the root cause, the fix and the regression test.

**E10. What does CI run?** [`ci.yml`](../.github/workflows/ci.yml): install, lint, build, tests, smoke
([`:30`](../.github/workflows/ci.yml#L30)), browser e2e with screenshots uploaded, and a Docker job that
builds the image and probes `/healthz` and the 401.

---

# Version 2 questions (M1 to M6): 20 more per role

With the 10 existing questions in each part, every role now has **30**. Answers are short on purpose; the file
links name where to look.

## Part B2: Member 1, MCP Server and Data (B11 to B30)

**B11. What did migration 003 add?** Waitlist, check-ins, notification prefs, outbox, idempotency keys, calendar tokens, weather alerts, `events.version` and `accounts.deleted_at`. The suite checks the table count (23).
**B12. How does a cancel promote the waitlist safely?** Cancel and promotion run in one `BEGIN IMMEDIATE` transaction, so two cancels cannot promote the same person or fill a seat twice.
**B13. Why IMMEDIATE and not DEFERRED?** It takes the write lock at the start; a deferred transaction could read a stale seat count and then fail to upgrade.
**B14. How are seats kept from going negative?** Capacity is checked inside the same transaction as the insert; the load test sends 200 racers at 10 seats.
**B15. What is an idempotency key?** A client-chosen key per user and tool; the same key and arguments return the first result, different arguments are refused (args hash).
**B16. Why not make every tool idempotent automatically?** Some calls are legitimately repeatable (search); only writes opt in, and the key is optional.
**B17. How does optimistic locking work?** `update_event` sends `expected_version`; the `UPDATE ... WHERE version = ?` changes zero rows if someone else saved first, and the caller gets a conflict.
**B18. How is the two-step `cancel_event` built?** First call returns a preview and the number of people affected; only a second call with confirmation cancels and notifies.
**B19. What does `eventsService.ts` buy us?** The tool, the REST route and the admin console share one implementation of create, update and cancel, so rules cannot drift.
**B20. How do ticket tokens work?** `v1.<base64(event:user:exp)>.<HMAC>`; the server recomputes and compares in constant time.
**B21. Why does check-in use a primary key?** `(event, user)` as primary key makes the database reject a second scan, even under a race.
**B22. How does the outbox retry?** Starts at 30 s, doubles, caps at 1 h, 6 attempts, then marks `dead`; the job picks up due rows.
**B23. What are quiet hours?** A per-user window that defers email and SMS only; in-app notifications are always immediate.
**B24. How are recommendations explained?** Each suggestion carries a reason (category you attended, same venue, time that fits); no hidden scoring.
**B25. How is the calendar feed protected?** A random token in the URL; only its hash is stored; revoking deletes it.
**B26. What happens when an account is deleted?** Soft delete first (login blocked), data purged after 30 days by a job; export is available before that.
**B27. What does `/metrics` expose?** Request counts and latency, tool-call counts; guarded by loopback or `METRICS_TOKEN`.
**B28. How is `tools/list` filtered by role?** The `POLICY` table maps each tool to roles; students see 7 of 13, and `tools/call` re-checks the same table.
**B29. What breaks if two organizers book one venue?** The venue clash check runs in the create/update transaction and returns a typed conflict.
**B30. What is not verified in your area?** Real SMTP/SMS delivery and multi-process deployment (the bus and rate limits are in-process).

## Part C2: Member 2, UI and MCP Apps (C11 to C30)

**C11. What pages did M3 add to the host?** Landing, login/sign-up, profile, the portal (browse, my events, tickets, notifications, organizer pages) and the admin console.
**C12. Why are the pages in the host and not in views?** Views are small `ui://` cards inside chat; full pages need routing, forms and long-lived state.
**C13. How is the CSP kept strict?** Hashed inline scripts only and no inline `style=` attributes (`style-src 'self'`), so injected markup cannot style or script.
**C14. Why `textContent` and never `innerHTML`?** User-written titles are shown to other users; this removes the stored-XSS path.
**C15. How does the live seat count work?** The page opens `/api/stream` with fetch and a bearer header and updates cards on `seats` events; it reconnects with back-off.
**C16. Why not `EventSource`?** It cannot send an Authorization header, and tokens in URLs leak into logs.
**C17. What was the browse-page race and the fix?** A slow earlier list response overwrote a newer one; a sequence number now drops stale responses.
**C18. How does the ticket dialog get its QR?** The server returns an SVG made by the `qrcode` package from the signed token; the page inserts it as an image, not as markup.
**C19. Can the camera scan be tested?** Not headless. The scan page has a manual paste path that is tested; the camera path is not verified.
**C20. How does the view show a Join waitlist button?** When a full event is shown, the view calls the `join_waitlist` tool through the bridge.
**C21. What are the sandbox rules for views?** Double iframe, separate origin :5174, `sandbox` attribute, no network from the view; messages go through the bridge only.
**C22. How did you fix "no view card on errors"?** The host renders an error card with the request id when a tool result is an error, instead of dropping the view.
**C23. How is the right view chosen per tool?** Each tool's `_meta.ui.resourceUri` names its view; the host reads it from `tools/list`.
**C24. How does the settings page keep a consistent layout?** One shared settings shell and form kit for profile, security, notifications and calendar.
**C25. How are guards done in the browser?** Anonymous users redirect to `/login?next=`; non-admins see a 403 screen. The server repeats every check.
**C26. How do you avoid layout shift for toasts?** Toasts live in a fixed region and are announced with `aria-live`.
**C27. What accessibility work was done?** Labels on inputs, keyboard-operable dialogs, focus return, contrast from tokens, `aria-live` for live updates.
**C28. What is the bundle budget?** The build fails if a view exceeds 60 kB gzipped; the host is about 67 kB.
**C29. How does dark/admin theming work?** Tokens in CSS variables; `theme-admin` swaps the accent and the side menu.
**C30. What would break in WebKit on `localhost`?** Sessions are lost on reload; demos use `127.0.0.1`.

## Part D2: Member 3, Security, Auth and Deployment (D11 to D30)

**D11. How are passwords stored?** argon2id with per-password salt; parameters in config.
**D12. Why 15-minute access tokens plus a refresh cookie?** A stolen access token dies quickly; the refresh token is httpOnly and rotates on each use.
**D13. What is refresh-token reuse detection?** Presenting an old refresh token revokes the whole session family.
**D14. How is CSRF handled for the cookie flow?** Origin check plus an HMAC token in a header; `/api` never accepts cookies at all.
**D15. How do OTPs resist brute force?** Hashed, 10-minute life, 5 tries, then locked; the attack test proves the right code fails after lockout.
**D16. How do you avoid account enumeration?** Sign-up, forgot-password and login give identical answers whether the email exists.
**D17. Why is 2FA mandatory for admins?** The role is the most powerful; `requireAdmin` needs the role **and** a 2FA-complete session.
**D18. Where is the role read from?** The database on every request, never from the token body, so a demotion works immediately.
**D19. What is `alg: none` and how are you safe?** An unsigned JWT; verification is pinned to HS256 and `typ` is checked.
**D20. How does mass assignment fail?** zod `.strict()` rejects unknown fields such as `role` or `status`.
**D21. How is IDOR prevented by construction?** No route takes a user id for member data; queries use the caller's id from the token.
**D22. What does the attack test file cover?** Auth bypass, role escalation, OTP brute force, token replay, CSRF, IDOR (15 cases).
**D23. What stops a metrics leak?** Loopback only, or a bearer `METRICS_TOKEN`, and no user data in labels.
**D24. How are secrets handled?** Only in `.env` (gitignored); `.env.example` has placeholders; auth secret file and key files are gitignored.
**D25. What does the docker-compose file run?** The app and Mailpit (a fake SMTP inbox) under a profile; CI validates it with `docker compose config`. Not run end to end here.
**D26. What does CI run?** Lint, type check, unit/integration/security tests, portal e2e, the load test, build, Docker job.
**D27. How are logs kept free of PII?** `maskPiiText` masks emails and phone numbers; request ids tie a report to a line.
**D28. What is CSV formula injection?** Cells starting `= + - @` run as formulas in spreadsheets; `csvCell` prefixes a quote.
**D29. What is the biggest known weakness?** Single-process state (rate limits, bus); scaling out needs shared stores. OAuth is documented but not built.
**D30. What is not verified?** Real email/SMS providers and a production TLS setup.

## Part E2: Member 4, Host, LLM and Testing (E11 to E30)

**E11. What are the agent loop limits?** 30 s per LLM call, 20 s per tool, 90 s per turn, 4 calls per step, a call repeated twice is stopped, results capped at 200,000 characters.
**E12. Why cap repeated calls?** A confused model can loop on one call; the cap ends it with a clear message.
**E13. What does `friendlyLlmError` do?** Turns quota, timeout and network errors into readable messages without leaking provider internals.
**E14. What does the mock handle now?** Search, register, cancel, edit and cancel events (with confirmation), waitlist and check-in; deterministic and offline.
**E15. What is the Gemini timeout and how is it tested?** `GEMINI_TIMEOUT_MS` (25 s); tests inject a fake client that never resolves.
**E16. What bug did the result cap cause?** A tighter cap truncated results and the browser cancel flow silently failed; the cap was raised and arrays are sliced, not strings.
**E17. How many tests are there?** 256 passed, 1 skipped (Mailpit, needs Docker): 78 unit, 134 integration, 44 security; plus browser suites.
**E18. What does the load test prove?** 200 users racing for 10 seats: exactly 10 succeed, 190 waitlisted with unique places, then 10 simultaneous cancels promote exactly 10.
**E19. Why autocannon?** One npm dev dependency, no global install, works from the same script as the race.
**E20. Why do browser tests need a host rebuild?** They serve `dist`; a stale build once hid a real fix.
**E21. How are time-dependent tests made reliable?** A fake clock; log in after moving it because tokens last 15 minutes.
**E22. What does `test:portal` cover?** Sign-up to admin console in Chromium and WebKit: register, waitlist promotion, ticket, settings, check-in, role guards.
**E23. Why did the e2e selectors fail before?** `.badge` matched other elements and the register card selector was too broad; they are scoped now.
**E24. How is the live promotion tested end to end?** Two browser contexts; cancel in one, assert the toast and ticket in the other.
**E25. What did ECONNRESET in the load test teach?** The listen backlog was too small for 200 simultaneous connects; it is now 1024, with retry only on connect errors.
**E26. How do tests avoid leaking secrets?** Seeds and keys are generated locally and gitignored; tests print no keys or OTPs.
**E27. What is `npm run demo`?** Seeds, starts server, sandbox and host, prints demo logins and URLs (never API keys); `--fresh` re-seeds.
**E28. How is the test report produced?** `npm run test:report` regenerates `docs/TEST_RESULTS.md` from real runs.
**E29. What is a flaky-test policy here?** Fix the cause (races, stale builds, clocks); no retries to hide failures.
**E30. What is not verified?** Real Gemini calls, real SMS/SMTP, the camera scan, and Docker/Mailpit.
