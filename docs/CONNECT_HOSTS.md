# Connecting real MCP hosts

> **Verification status:** the exact stdio launch command below was verified the way a host runs it:
> the local `tsx` binary with absolute paths, started from an unrelated working directory, returned all 6
> tools over raw JSON-RPC. The HTTP endpoint with a Bearer key is covered by the smoke and security tests.
> The configs have **not** been tried inside Claude Desktop or VS Code on this machine. Use the checklist
> at the end to confirm them.

Before you start:

```bash
npm install && npm run seed && npm run build:ui
```

Pick a key from `.keys.local.json`. The organizer key shows all 13 tools; a student key shows 7. In the
snippets below, replace `/ABS/PATH/campuspulse-mcp` with the absolute path of this folder (`pwd`).

**Why absolute paths?** Hosts start servers from their own working directory. `DATABASE_PATH` and `.env`
are resolved relative to that directory, so always pass an absolute `DATABASE_PATH`. We call the
project's local `tsx` binary because nothing is installed globally.

## Claude Desktop

Open the config file: Settings → Developer → Edit Config. On macOS it is
`~/Library/Application Support/Claude/claude_desktop_config.json`; on Windows,
`%APPDATA%\Claude\claude_desktop_config.json`.

### stdio (recommended for local use)

```json
{
  "mcpServers": {
    "campuspulse": {
      "command": "/ABS/PATH/campuspulse-mcp/node_modules/.bin/tsx",
      "args": ["/ABS/PATH/campuspulse-mcp/server/src/index.stdio.ts"],
      "env": {
        "CAMPUSPULSE_API_KEY": "cp_live_PASTE_ORGANIZER_KEY",
        "DATABASE_PATH": "/ABS/PATH/campuspulse-mcp/data/campuspulse.db"
      }
    }
  }
}
```

On Windows, use `node_modules\\.bin\\tsx.cmd` as the command.

Restart Claude Desktop fully (quit, then reopen). If the server fails to start, check the log at
`~/Library/Logs/Claude/mcp-server-campuspulse.log`. All our logs go to stderr, so they appear there.

### Streamable HTTP (remote or shared server)

Start the server with `npm run start:http`, or deploy it (see [DEPLOY.md](DEPLOY.md)). Then add it as a
custom connector (Settings → Connectors → Add custom connector) with the URL `https://<host>/mcp`.

Custom connectors expect OAuth, and our server uses API keys (see SECURITY.md for the OAuth path). Until
OAuth is added, use the `mcp-remote` bridge, which runs locally through `npx` and adds the header:

```json
{
  "mcpServers": {
    "campuspulse-remote": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:3001/mcp", "--header", "Authorization:Bearer ${CP_KEY}"],
      "env": { "CP_KEY": "cp_live_PASTE_KEY" }
    }
  }
}
```

## VS Code (GitHub Copilot agent mode)

Create `.vscode/mcp.json` in the workspace, or run **MCP: Add Server**. The `inputs` block makes VS Code
prompt for the key once and store it securely, so the key never sits in a file.

### stdio

```json
{
  "inputs": [
    { "type": "promptString", "id": "cp-key", "description": "CampusPulse API key", "password": true }
  ],
  "servers": {
    "campuspulse": {
      "type": "stdio",
      "command": "${workspaceFolder}/node_modules/.bin/tsx",
      "args": ["${workspaceFolder}/server/src/index.stdio.ts"],
      "env": {
        "CAMPUSPULSE_API_KEY": "${input:cp-key}",
        "DATABASE_PATH": "${workspaceFolder}/data/campuspulse.db"
      }
    }
  }
}
```

### Streamable HTTP

```json
{
  "inputs": [
    { "type": "promptString", "id": "cp-key", "description": "CampusPulse API key", "password": true }
  ],
  "servers": {
    "campuspulse-http": {
      "type": "http",
      "url": "http://127.0.0.1:3001/mcp",
      "headers": { "Authorization": "Bearer ${input:cp-key}" }
    }
  }
}
```

Open the Chat view, switch to **Agent** mode, and click the tools icon. `campuspulse` should be listed
with its tools.

## MCP Inspector

```bash
npm run inspect -- organizer     # or: student | admin
```

This opens the Inspector UI in the browser, connected over stdio with that role's key. The same
Inspector can test HTTP: choose transport "Streamable HTTP", URL `http://127.0.0.1:3001/mcp`, and add the
header `Authorization: Bearer <key>`.

## How to verify (checklist)

| Check | Expected |
|---|---|
| The tool list with an organizer key | 13 tools: `search_events`, `get_event_details`, `register_for_event`, `cancel_registration`, `my_registrations`, `join_waitlist`, `leave_waitlist`, `create_event`, `update_event`, `cancel_event`, `check_in`, `suggest_best_slot`, `event_analytics` |
| The tool list with a student key | 5 tools (`search_events`, `get_event_details`, `register_for_event`, `cancel_registration`, `my_registrations`). The organizer tools are absent. |
| Ask: "What tech events are coming up?" | The host calls `search_events {category:"tech"}` and lists real seeded events |
| Ask: "Tell me about event 13" | `get_event_details` returns the Cricket Tournament with a forecast for its date (outdoor venue) |
| Resources panel | `campus://venues`, `campus://policies/event-rules`, and the `campus://events/{id}` template. With an admin key, also `campus://audit/recent` |
| Prompts | `plan_event` (organizer and admin) and `weekly_digest` |
| UI (hosts that support MCP Apps) | `search_events` renders the events board inline. Hosts without MCP Apps show the text `content`, which is complete on its own. |
| A wrong key | stdio: the server exits with code 1 and logs "CAMPUSPULSE_API_KEY is missing or invalid" to stderr. HTTP: 401. |
