# Rubric map (100 marks)

Status key:
- **Verified**: run on the build machine.
- **Implemented, not verified here**: the code or config exists, but it was not run on that machine.

## 1. Problem identification and planning (5)

- **Evidence:** [PLAN.md](PLAN.md); README "what and why"
- **Demo:** slide 2
- **Status:** Verified (documents exist)

## 2. MCP architecture and concepts (10)

- **Evidence:**
  - [ARCHITECTURE.md](ARCHITECTURE.md): component diagram, sequence diagram, transport table.
  - Transports: [`index.stdio.ts`](../server/src/index.stdio.ts) and [`http/app.ts`](../server/src/http/app.ts).
  - Inspector: [`mcpClient.ts:34`](../host/src/mcpClient.ts#L34).
- **Command:** `npm run smoke`. It exercises both transports.
- **Demo:** the inspector panel during the demo.
- **Status:** Verified (smoke 21/21 over stdio and HTTP; curl `/healthz` and 401)

## 3. MCP server development (15)

- **Evidence:**
  - 13 tools in `server/src/tools/`.
  - 4 resources in [`dataResources.ts`](../server/src/resources/dataResources.ts).
  - 2 prompts in [`prompts.ts`](../server/src/prompts/prompts.ts).
  - Remote deployment: [`Dockerfile`](../Dockerfile) and [DEPLOY.md](DEPLOY.md).
- **Command:** `npm run test:integration`
- **Status:**
  - Verified: tools, resources and prompts. The production start command was run locally.
  - Implemented, not verified here: `docker build`. The Docker daemon was not running; CI builds the
    image.

## 4. Frontend / UI (10)

- **Evidence:** `host/public/` (chat, role switcher, theme, inspector); `ui/src/{events,schedule,dashboard}`
  with loading, empty, error and success states.
- **Command:** `npm run test:e2e`. Screenshots are in `docs/screenshots/`.
- **Status:** Verified

## 5. Tool integration and communication (15)

- **Evidence:**
  - Open-Meteo: [`weather.ts`](../server/src/services/weather.ts).
  - LLM loop: [`agent.ts`](../host/src/agent.ts) and [`gemini.ts`](../host/src/llm/gemini.ts).
  - Inspector.
- **Command:** `npm run smoke` (mock LLM); `SMOKE_LIVE_WEATHER=1 npm run smoke`
- **Status:**
  - Verified: the loop with the mock provider, and live Open-Meteo.
  - **Implemented, not verified here:** real Gemini calls, because no API key was available. The
    declaration conversion is unit-tested.

## 6. UI resources and rendering (10)

- **Evidence:**
  - [`uiResources.ts`](../server/src/resources/uiResources.ts).
  - `registerAppTool` in [`defineTool.ts:135`](../server/src/tools/defineTool.ts#L135).
  - The sandbox: [`sandbox.html`](../host/public/sandbox.html).
  - `callServerTool`: [`events/main.ts:109`](../ui/src/events/main.ts#L109).
- **Command:** `npm run test:e2e`. It checks the cross-origin proxy and the `null` view origin, and
  clicks Register inside the sandbox.
- **Status:** Verified

## 7. Security and error handling (10)

- **Evidence:** `server/src/auth/`, [`errors.ts`](../server/src/lib/errors.ts), [SECURITY.md](SECURITY.md),
  `tests/security/`.
- **Command:** `npm run test:security` (23 tests)
- **Status:** Verified

## 8. Testing and validation (5)

- **Evidence:** `tests/`, [TESTING.md](TESTING.md), [TEST_RESULTS.md](TEST_RESULTS.md),
  `scripts/smoke.ts`, and the Inspector steps.
- **Command:** `npm test` (101), `npm run smoke`
- **Status:**
  - Verified: tests and smoke.
  - Implemented, not verified here: the MCP Inspector walkthrough, which is a manual procedure.

## 9. Innovation and real-world applicability (5)

- **Evidence:**
  - Weather-aware ranking: [`scheduling.ts:67`](../server/src/services/scheduling.ts#L67).
  - The inspector panel.
  - Role-based visibility: [`createServer.ts:55`](../server/src/createServer.ts#L55).
- **Status:** Verified

## 10. Presentation and demonstration (5)

- **Evidence:** [PRESENTATION.md](PRESENTATION.md): slides, demo script, and fallbacks.
- **Status:** Verified that the demo steps work (e2e and smoke). The rehearsal itself is for the team.

## 11. Viva voce (10)

- **Evidence:** [VIVA.md](VIVA.md): 15 shared questions + 4 × 10 role questions, with file:line answers.
  Also [TASKS.md](TASKS.md) checklists and [TEAM.md](TEAM.md) ownership.
- **Status:** Verified (documents exist; line numbers checked at writing time)
