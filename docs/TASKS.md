# Tasks: backlog and "must be able to explain" checklists

The foundation is complete and tested. Each member continues on their own branch (see [TEAM.md](TEAM.md)).
Tasks are ordered by priority. ★ marks the recommended first task.

## Member 1: MCP Server and Data (`feat/server`)

**Backlog**
1. ★ Add a `cancel_registration` tool (student+, self only), with tests that mirror `register_for_event`.
2. Waitlist: when an event is full, offer to join a waitlist, and promote the first person on
   cancellation.
3. Recurring events: add `create_event` with `repeat_weekly: n`, checking conflicts for every
   occurrence.
4. Hourly forecast for event time windows. Today the forecast is daily; use Open-Meteo's
   `hourly=precipitation_probability`.
5. Migration scripts (numbered SQL files), so schema changes do not require a re-seed.

**Must be able to explain**
- [ ] The tool registration path from `registerTool` to `run` (VIVA B1)
- [ ] `content` vs `structuredContent` vs `outputSchema`
- [ ] Resource templates, and the 4 resources
- [ ] The conflict-detection SQL and the `overlaps` formula
- [ ] Why `BEGIN IMMEDIATE` prevents overselling
- [ ] The slot score formula and its rules
- [ ] The weather cache, retry and degradation
- [ ] What the 2 prompts return

## Member 2: UI and MCP Apps (`feat/ui`)

**Backlog**
1. ★ A "Book this slot" button in the schedule view that calls `create_event` via `callServerTool` and
   shows the created or conflict state. The view already renders both states.
2. An event details card view for `get_event_details`, with the forecast icon.
3. Paging and filter controls in the events board (category chips, date range), sent through
   `search_events`.
4. Accessibility pass: keyboard focus order, `aria-live` for status, and a contrast check in both themes.
5. Use `app.sendMessage` so the view can ask the model follow-up questions ("Find similar events").

**Must be able to explain**
- [ ] The `ui://` resource, its MIME type, and the `_meta.ui.resourceUri` link
- [ ] The double-iframe sandbox and the opaque origin
- [ ] `App` lifecycle: connect, tool input/result, host context and theme
- [ ] The `callServerTool` path back to the server
- [ ] Why there is no `innerHTML`; how XSS is prevented
- [ ] The empty CSP lists, and the single-file build
- [ ] How the jsdom harness tests views

## Member 3: Security, Auth and Deployment (`feat/security`)

**Backlog**
1. ★ Key rotation: a `scripts/keys.ts rotate <userId>` command that issues a new key and stores only its
   hash, plus an expiry column.
2. An OAuth 2.1 resource-server prototype behind a flag (Protected Resource Metadata + JWT verification),
   following SECURITY.md.
3. A shared rate-limit store, and per-tool limits (for example, `create_event` 10/min).
4. Deploy to Render using DEPLOY.md, and record the URL and evidence in RUBRIC_MAP.
5. Add `npm audit --omit=dev` and a container scan (Trivy) to CI.

**Must be able to explain**
- [ ] Key generation, hashing and `timingSafeEqual`
- [ ] The 3 RBAC layers, and authorize-before-validate (bug 8)
- [ ] Every HTTP middleware, in order, and why `/healthz` comes first (bug 10)
- [ ] The error model: tool errors vs JSON-RPC errors vs HTTP errors
- [ ] The prompt-injection defenses
- [ ] Audit redaction
- [ ] The Dockerfile stages and required environment variables
- [ ] The OAuth migration path

## Member 4: Host, LLM and Testing (`feat/host`)

**Backlog**
1. ★ Verify Gemini end to end with a real key (`LLM_PROVIDER=gemini`), add the result to TESTING.md,
   and record a fallback video.
2. Stream model text to the chat (SSE) instead of waiting for the whole turn.
3. Expose the `plan_event` and `weekly_digest` prompts in the host UI as slash commands.
4. A coverage report (`vitest --coverage`) in CI with a threshold.
5. Verify the Claude Desktop and VS Code configs from CONNECT_HOSTS.md, with screenshots.

**Must be able to explain**
- [ ] The tool-calling loop and `MAX_STEPS`
- [ ] Converting MCP schemas to Gemini declarations, and thought signatures
- [ ] What the mock provider does and does not replace
- [ ] The inspector: `InspectingTransport` and SSE
- [ ] One client per role, and why keys never reach the browser
- [ ] The test pyramid and in-memory transport integration tests
- [ ] Two bugs from the bug log
- [ ] The CI jobs
