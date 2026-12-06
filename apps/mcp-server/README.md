# @af/mcp-server

A stdio [MCP](https://modelcontextprotocol.io) server that lets an agent such as Claude Code submit and follow Agent Factory tasks. It is a thin adapter over the public API (`@af/client`); all task state lives on the server.

## Use from Claude Code

```sh
claude mcp add agent-factory \
  --env AF_API_URL=https://factory.example.com \
  --env AF_API_TOKEN=<your token> \
  -- pnpm --dir /path/to/agent-factory --filter @af/mcp-server start
```

Or put the equivalent entry in a project `.mcp.json`:

```json
{
  "mcpServers": {
    "agent-factory": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/agent-factory", "--filter", "@af/mcp-server", "start"],
      "env": {
        "AF_API_URL": "https://factory.example.com",
        "AF_API_TOKEN": "<your token>"
      }
    }
  }
}
```

The same `mcpServers` entry works in Google Antigravity's MCP configuration.

If `AF_API_URL` / `AF_API_TOKEN` are not set, the server reads `~/.config/agent-factory/config.json`, the file `af login` writes, so after `af login` the `env` block can be omitted.

## Tools

| Tool              | What it does                                                                          |
| ----------------- | ------------------------------------------------------------------------------------- |
| `submit_task`     | Create a background task (optionally on an existing PR via `pr`); may ask a question. |
| `list_tasks`      | The user's tasks, newest first, optionally filtered by status.                        |
| `get_task`        | Status, phase, pending question with options, PR link, and the last ~15 events.       |
| `get_task_events` | The event log after a sequence number.                                                |
| `wait_for_task`   | Block until the task finishes or needs input, or a timeout (default 120 s, max 600).  |
| `reply_to_task`   | Answer the pending question. The agent must ask the human, not answer for them.       |
| `send_message`    | Steer a working task, or follow up on a stopped one (same branch and PR).             |
| `cancel_task`     | Cancel a task.                                                                        |
| `delete_task`     | Delete a stopped task and its history. Pull requests it opened stay.                  |
| `list_repos`      | The TLAs and repos the user may use.                                                  |

API errors come back as tool results with `isError: true` and the server's message. Nothing but JSON-RPC is written to stdout; diagnostics go to stderr.
