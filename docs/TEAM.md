# Team

Three members. Each owns an area end to end and must be able to explain it in the viva
(see [VIVA.md](VIVA.md) and [TASKS.md](TASKS.md)).

| Member | Role | Owns | Branch |
|---|---|---|---|
| 1 | Backend and MCP server lead | all of `server/` (tools, resources, prompts, `db/` and migrations, `services/`, `accounts/`, `portal/` REST routes, `auth/`, `http/`, `lib/`), `scripts/seed.ts`, `Dockerfile`, `docker-compose.yml`, `tests/integration/`, `tests/security/`, `docs/SECURITY.md`, `AUTH.md`, `API.md`, `DEPLOY.md` | `feat/server` |
| 2 | Host app and AI lead | `host/src/` except `pages/`: `server.ts`, `agent.ts` (the tool-calling loop and its limits), `llm/` (Gemini, mock), `mcpClient.ts`, `inspector.ts`, `bridge/` (chat, sandbox and view rendering, session and token), `auth/` (login pages), `host/public/sandbox.html`, `docs/CONNECT_HOSTS.md` | `feat/host` |
| 3 | App screens, testing and presentation lead | `ui/` (the three `ui://` views), `host/src/pages/` (landing, portal, admin console), `host/src/styles/`, `tests/unit/`, `tests/uiHarness.ts`, `scripts/e2e-*.ts`, `smoke.ts`, `load-test.ts`, `live-check.ts`, `.github/`, `docs/TESTING.md`, `PRESENTATION.md`, `DEMO.md`, `VIVA.md` | `feat/screens` |

Ownership is enforced by [`CODEOWNERS`](../CODEOWNERS). Replace `@member1` to `@member3` with real GitHub usernames.

## Where the areas meet

| Boundary | Member 1 gives | Member 2 or 3 uses it for |
|---|---|---|
| `tools/list` and `tools/call` over `/mcp` | typed tools with a role policy | M2's agent loop turns them into model function declarations |
| `_meta.ui.resourceUri` on a tool | the link to a `ui://` view | M2 renders the view in the sandbox; M3 builds the view |
| `/auth/*` and `/api/*` | accounts and portal REST (bearer) | M2 holds the token in memory; M3's pages call the API |
| `npm run demo` and the seeded data | seed and migrations | M3's tests and the live demo |

A change that crosses a boundary (a new tool, a new route, a new response field) is agreed in the PR by both owners.

## Workflow

1. Branch from `main`: `git switch -c feat/<area>` (or `feat/<area>-<topic>` for bigger tasks).
2. Make small commits using the conventions below.
3. Before opening a PR, run `npm run lint && npm run typecheck && npm test && npm run smoke`.
   Run `npm run test:ui`, `test:portal` and `test:load` when you touch pages, views or seat logic.
4. Open a PR using the template. You need one approval from the code owner of every touched area.
5. Squash-merge. Do not push directly to `main`.

## PR rules

- One topic per PR, ideally under 400 changed lines.
- Every behavior change needs a test. Every bug fix needs a regression test, plus a row in the TESTING.md bug log.
- No secrets, `.env`, keys or databases in the diff. CI's secret-scan test fails if any are present.
- If you move code that VIVA.md or RUBRIC_MAP.md references, update the line numbers.
- CI must be green.

## Commit convention (Conventional Commits)

`<type>(<scope>): <summary>`. Types: `feat`, `fix`, `test`, `docs`, `refactor`, `style`, `chore`, `ci`.
Scopes: `server`, `ui`, `host`, `security`, `deploy`, `tests`.

Example: `fix(server): reject events that end after 23:00`.
