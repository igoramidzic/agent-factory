import type { AgentFactoryClient } from "@af/client";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createTools, type Tool } from "./tools";

export function createServer(client: AgentFactoryClient): McpServer {
  return serverWithTools(createTools(client));
}

export function serverWithTools(tools: Tool[]): McpServer {
  const server = new McpServer({ name: "agent-factory", version: "0.1.0" });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.shape,
        annotations: tool.annotations,
      },
      // Validation already ran in the SDK; `call` re-parses so the handler stays testable alone.
      (args: unknown, extra) => tool.call(args, { signal: extra.signal }),
    );
  }
  return server;
}
