## What and why

<!-- One or two sentences. Link the task from docs/TASKS.md. -->

## Area

- [ ] Backend and MCP server (tools, DB, accounts, security, deploy): Member 1
- [ ] Host app and AI (agent loop, LLM, bridge, sandbox): Member 2
- [ ] Screens, testing and presentation (ui views, pages, tests, CI): Member 3

## Checklist

- [ ] `npm run lint && npm run build && npm test` pass locally
- [ ] `npm run smoke` passes (and `npm run test:e2e` if the UI or host changed)
- [ ] New behaviour has a test (bug fixes: a regression test)
- [ ] No secrets, keys or `.env` values in the diff
- [ ] Docs updated (tool list, RUBRIC_MAP, VIVA answers if line numbers moved)
- [ ] Conventional commit messages (`feat:`, `fix:`, `test:`, `docs:`, `chore:`)

## How to verify

<!-- Commands or prompts a reviewer can run. -->
