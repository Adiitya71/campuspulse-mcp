# Tasks: backlog and "must be able to explain" checklists

Version 2 is built and tested (see [PLAN.md](PLAN.md)). Each member continues on their own branch
(see [TEAM.md](TEAM.md)). Tasks are ordered by priority. ★ marks the recommended first task. Items are things that
are **not** in the code today.

## Member 1: Backend and MCP server lead (`feat/server`)

**Backlog**
1. ★ OAuth 2.1 for `/mcp` (milestone M2, skipped in v2): add it beside API keys and access tokens without breaking
   either. Start from [SECURITY.md](SECURITY.md) "OAuth 2.0: the production path".
2. Recurring events: `create_event` with `repeat_weekly: n`, checking venue conflicts for every occurrence.
3. Hourly forecast for event time windows (Open-Meteo `hourly=precipitation_probability`); today it is daily.
4. Shared stores for scale-out: the live bus, rate limits and metrics are in one process today. Move them to
   Redis (or similar) and re-run `npm run test:load`.
5. Prove a real SMTP and a real SMS provider with a test account (only fakes and the console provider ran).

**Must be able to explain**
- [ ] A tool from `registerTool` to `run`, and the role policy (VIVA B1, B28)
- [ ] `BEGIN IMMEDIATE`, seats never below zero, waitlist promotion in the cancel transaction
- [ ] Idempotency keys and `expected_version`
- [ ] The account flow: argon2id, OTP, refresh rotation and reuse detection, CSRF, 2FA ([AUTH.md](AUTH.md))
- [ ] Signed tickets and the check-in primary key
- [ ] The outbox, quiet hours, soft delete and purge
- [ ] HTTP hardening and the attack tests ([SECURITY.md](SECURITY.md))
- [ ] Docker, compose, and why Node 24.7 is required

## Member 2: Host app and AI lead (`feat/host`)

**Backlog**
1. ★ Run the chat against real Gemini with a free-tier key, record what differs from the mock, and fix the gaps
   (nothing was verified against the real model).
2. Streaming replies: show the model's text as it arrives instead of after the turn.
3. Per-user chat history stored server-side (today `abort` resets it).
4. A prompt-injection test set: event titles that try to give the model orders, and the assertions that the loop
   still obeys the role's tool list.
5. Try the server in Claude Desktop and VS Code with [CONNECT_HOSTS.md](CONNECT_HOSTS.md) and fix the snippets.

**Must be able to explain**
- [ ] The loop in `agent.ts`: steps, the limits (30 s model, 20 s tool, 90 s turn, 4 calls per step, repeats) and
      why each exists
- [ ] How a tool schema becomes a Gemini function declaration, and thought signatures
- [ ] The mock provider: what it replaces and what stays real
- [ ] `mcpClient.ts` and the inspector's `InspectingTransport`
- [ ] The double-iframe sandbox, the opaque origin, and the bridge between the view and the server
- [ ] Where the access token lives and how a reload recovers the session
- [ ] `friendlyLlmError` and why results sent to the model are capped by slicing arrays

## Member 3: App screens, testing and presentation lead (`feat/screens`)

**Backlog**
1. ★ Firefox in the browser suites (only Chromium and WebKit run today), and a camera test for the QR scan
   (headless browsers have no camera).
2. Playwright Test specs (`@playwright/test` runner) in place of the current script-style suites, if the team
   prefers its reports and traces.
3. Screens: calendar view of "My events", and a mobile layout pass on the admin console.
4. Accessibility: run axe on every portal and admin page, not only the three views.
5. Rehearse [DEMO.md](DEMO.md) twice and time it; record a fallback screen capture.

**Must be able to explain**
- [ ] The three `ui://` views, `_meta.ui.resourceUri` and `callServerTool` from inside a view
- [ ] Why there is no `innerHTML`, and the CSP (hashed inline scripts, no inline styles)
- [ ] The route guards in the browser and why the server repeats them
- [ ] Live updates: the SSE stream, the sequence guard against stale list responses
- [ ] The test map: 256 vitest tests plus `test:ui`, `test:portal`, `test:e2e`, `smoke`, `test:load`, `test:live`
      ([TESTING.md](TESTING.md)), and what is **not** verified
- [ ] The race test: 200 users, 10 seats
- [ ] The 5-minute demo and its fallbacks
