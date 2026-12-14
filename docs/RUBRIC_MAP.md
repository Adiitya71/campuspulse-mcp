# Rubric map (100 marks), version 2

Status key:
- **Verified**: run on the build machine, output seen.
- **Implemented, not verified here**: the code or config exists but was not run end to end here.

Current totals: 256 vitest tests passed (1 skipped: the Mailpit test, which needs Docker); `test:ui` 55/55;
`test:portal` 24/24; `smoke` 21/21; `test:e2e` pass; `test:load` pass; `test:live` pass.

## 1. Problem identification and planning (5)

- **Evidence:** [PLAN.md](PLAN.md) (problem, 7 objectives, scope, non-goals, success criteria, milestones);
  [TEAM.md](TEAM.md), [TASKS.md](TASKS.md); README "what and why".
- **Demo:** slide 2.
- **Status:** Verified (documents exist; every "Verified" row in PLAN.md names a command).

## 2. MCP architecture and concepts (10)

- **Evidence:**
  - [ARCHITECTURE.md](ARCHITECTURE.md): host/client/server diagram, sequence diagram, transports, v2 component and route diagrams.
  - Transports: [`index.stdio.ts`](../server/src/index.stdio.ts) and [`http/app.ts`](../server/src/http/app.ts).
  - Inspector: `InspectingTransport` in [`mcpClient.ts`](../host/src/mcpClient.ts).
- **Command:** `npm run smoke` (both transports).
- **Demo:** slide 4 and the inspector panel.
- **Status:** Verified (smoke 21/21).

## 3. MCP server development (15)

- **Evidence:**
  - 13 tools in [`server/src/tools/`](../server/src/tools/) (students see 7).
  - 4 resources in [`dataResources.ts`](../server/src/resources/dataResources.ts); 2 prompts in [`prompts.ts`](../server/src/prompts/prompts.ts).
  - Shared services (waitlist, tickets, outbox, events) in [`server/src/services/`](../server/src/services/) and `portal/eventsService.ts`.
  - Docker: [`Dockerfile`](../Dockerfile), [`docker-compose.yml`](../docker-compose.yml), [DEPLOY.md](DEPLOY.md).
- **Command:** `npm run test:integration`; `npm run test:load`.
- **Status:**
  - Verified: tools, resources, prompts, waitlist, tickets, the 200-user race, the production start command.
  - Implemented, not verified here: `docker build` and `docker compose up` (no Docker daemon on the build machine).

## 4. Frontend / UI (10)

- **Evidence:**
  - Chat host: `host/src/bridge/`, `host/public/`.
  - Portal and admin console: [`host/src/pages/`](../host/src/pages/) (landing, browse, My events, tickets, check-in, settings, admin pages).
  - Views: [`ui/src/`](../ui/src/) with loading, empty, error and success states.
  - Screenshots in `docs/screenshots/`.
- **Command:** `npm run test:ui`, `npm run test:portal`, `npm run test:e2e`, `npm run test:live` (needs `npm run demo` running).
- **Status:** Verified in Chromium and WebKit. Firefox and a real phone were not tested.

## 5. Tool integration and communication (15)

- **Evidence:**
  - Open-Meteo: [`weather.ts`](../server/src/services/weather.ts).
  - Chat loop and its limits: [`agent.ts`](../host/src/agent.ts); Gemini adapter: [`gemini.ts`](../host/src/llm/gemini.ts); offline mock: `host/src/llm/mock*.ts`.
  - REST and tool reference: [API.md](API.md). Idempotency keys and optimistic locking in [`defineTool.ts`](../server/src/tools/defineTool.ts).
- **Command:** `npm run smoke`; `npm run test:unit` (agent limits, Gemini adapter with a fake client).
- **Status:**
  - Verified: the loop with the mock, live Open-Meteo, the limits.
  - **Not verified:** real Gemini calls (no key was used); real SMTP and SMS.

## 6. UI resources and rendering (10)

- **Evidence:**
  - [`uiResources.ts`](../server/src/resources/uiResources.ts); `registerAppTool` in [`defineTool.ts`](../server/src/tools/defineTool.ts).
  - The sandbox: [`sandbox.html`](../host/public/sandbox.html) and `host/src/bridge/views.ts`.
  - `callServerTool` from a view: [`ui/src/events/main.ts`](../ui/src/events/main.ts).
- **Command:** `npm run test:ui` (cross-origin proxy, opaque view origin, Register inside the sandbox, axe in both themes, no start-timeout).
- **Status:** Verified.

## 7. Security and error handling (10)

- **Evidence:** [SECURITY.md](SECURITY.md) (threat tables, M5/M6 controls, attack table), [AUTH.md](AUTH.md),
  `server/src/auth/`, `server/src/accounts/`, [`errors.ts`](../server/src/lib/errors.ts), `tests/security/`.
- **Command:** `npm run test:security` (44 tests, including 15 attack tests: auth bypass, role escalation, OTP brute force, token replay, CSRF, IDOR).
- **Status:** Verified. OAuth for `/mcp` was skipped on purpose; real mail and SMS providers are not verified.

## 8. Testing and validation (5)

- **Evidence:** `tests/`, [TESTING.md](TESTING.md), [TEST_RESULTS.md](TEST_RESULTS.md), `scripts/smoke.ts`,
  `scripts/e2e-*.ts`, `scripts/load-test.ts`, `scripts/live-check.ts`, CI in `.github/workflows/ci.yml`.
- **Command:** `npm test` (256 passed, 1 skipped), `npm run smoke`, `npm run test:load`.
- **Status:**
  - Verified: all of the above on the build machine.
  - Implemented, not verified here: CI has never run on GitHub (nothing is pushed); the MCP Inspector walkthrough is manual.

## 9. Innovation and real-world applicability (5)

- **Evidence:**
  - Weather-aware ranking: `rankSlots` in [`scheduling.ts`](../server/src/services/scheduling.ts); weather alerts to organizers and students.
  - Waitlist with transactional promotion; signed QR tickets; live updates over SSE; role-filtered tool lists.
  - Protocol inspector panel.
- **Status:** Verified.

## 10. Presentation and demonstration (5)

- **Evidence:** [PRESENTATION.md](PRESENTATION.md) (10 slides, speaker split, fallbacks), [DEMO.md](DEMO.md) (5-minute script), `npm run demo`.
- **Status:** Verified that every demo step works (`test:portal`, `test:live`, `smoke`). The rehearsal itself is for the team.

## 11. Viva voce (10)

- **Evidence:** [VIVA.md](VIVA.md): shared questions plus 30 role questions for each of the 3 members, with
  links to the code; [TASKS.md](TASKS.md) "must be able to explain" lists; [TEAM.md](TEAM.md) ownership.
- **Status:** Every answer was re-read against the code (see the change list in the commit message and
  the "Checked" note at the top of VIVA.md).
