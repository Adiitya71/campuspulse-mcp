# Team

| Member | Role | Owns | Branch |
|---|---|---|---|
| 1 | MCP Server and Data | `server/src/tools`, `resources`, `prompts`, `db`, `services`, `scripts/seed.ts` | `feat/server` |
| 2 | UI and MCP Apps | `ui/`, `server/src/resources/uiResources.ts`, `host/src/bridge/web.ts`, `host/public/sandbox.html` | `feat/ui` |
| 3 | Security, Auth and Deployment | `server/src/auth`, `server/src/http`, `server/src/lib/errors.ts`, `lib/audit.ts`, `Dockerfile`, `docs/SECURITY.md`, `docs/DEPLOY.md` | `feat/security` |
| 4 | Host, LLM and Testing | `host/src` (except bridge), `tests/`, `scripts/smoke.ts`, `scripts/e2e-browser.ts`, `.github/`, `docs/TESTING.md` | `feat/host` |

Ownership is enforced by [`CODEOWNERS`](../CODEOWNERS). Replace `@member1` to `@member4` with real
GitHub usernames.

## Workflow

1. Branch from `main`: `git switch -c feat/<area>` (one branch per area, or `feat/<area>-<topic>` for
   bigger tasks).
2. Make small commits using the conventions below.
3. Before opening a PR, run `npm run lint && npm run build && npm test && npm run smoke`.
4. Open a PR using the template. You need one approval from the code owner of every touched area.
5. Squash-merge. Do not push directly to `main`.

## PR rules

- One topic per PR, ideally under 400 changed lines.
- Every behavior change needs a test. Every bug fix needs a regression test, plus a row in the TESTING.md
  bug log.
- No secrets, `.env`, keys or databases in the diff. CI's secret-scan test fails if any are present.
- If you move code that VIVA.md or RUBRIC_MAP.md references, update the line numbers.
- CI must be green.

## Commit convention (Conventional Commits)

`<type>(<scope>): <summary>`. Types: `feat`, `fix`, `test`, `docs`, `refactor`, `style`, `chore`, `ci`.
Scopes: `server`, `ui`, `host`, `security`, `deploy`, `tests`.

Example: `fix(server): reject events that end after 23:00`.
