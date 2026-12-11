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
based on [`POLICY`](../server/src/auth/policy.ts#L11). Handlers also re-check. A student sees 3 tools; an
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
