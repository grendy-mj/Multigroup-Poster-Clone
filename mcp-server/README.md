# FB Poster Local MCP Bridge

Zero-dependency local bridge connecting MCP clients (Claude Desktop, Cursor, CLI agents, or HTTP MCP clients) to the **FB Poster** Chrome extension.

## Security model
- Binds strictly to `127.0.0.1:4789` (override via `FBP_MCP_PORT`).
- Protected by a random 6-character pairing code and Bearer token stored in `mcp-server/state.json` (gitignored).
- **Never receives Facebook passwords or cookies.** Syncs only non-sensitive metadata (Setup List names/counts, template titles, schedule summaries, daily count, active run state).
- **Draft-only:** `create_draft` always lands inside a **Pending AI Draft** card in the Chrome Side Panel. Posting only starts when you click **Load into composer** and confirm **Publish Now** or **Set Schedule**.

## Start the bridge
```powershell
node C:\Users\Grendy\Documents\fb-poster\mcp-server\server.js
```
Copy the printed **Bridge URL** (`http://127.0.0.1:4789`) and **Pairing Code** into **FB Poster → AI (plug icon) → Connect**.

## Connect an MCP client
- **Stdio clients** (Claude Desktop, Cursor, etc.):
  ```json
  {
    "mcpServers": {
      "fb-poster": {
        "command": "node",
        "args": ["C:\\Users\\Grendy\\Documents\\fb-poster\\mcp-server\\server.js", "--stdio"]
      }
    }
  }
  ```
- **HTTP MCP clients:** `POST http://127.0.0.1:4789/mcp` (JSON-RPC 2.0).

## Available tools
- `list_group_lists` — read saved Setup Lists and group counts
- `list_templates` — read saved template names
- `list_schedules` — read scheduled & recent runs
- `get_status` — read pairing state, daily count, active run, waiting comments
- `create_draft` — queue a draft (`text`, optional `versions`, `listId`/`listName`, up to 3 `comments` with `delayMinutes`, `bgStyle`, `scheduleAt`) for review in Chrome
