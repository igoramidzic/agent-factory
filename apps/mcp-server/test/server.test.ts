import type { AgentFactoryClient } from "@af/client";
import { makeTask } from "@af/client/testing";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server";

describe("MCP wiring", () => {
  it("lists tools and round-trips a call through the protocol", async () => {
    const client = {
      catalog: vi.fn(),
      listTasks: vi.fn(() => Promise.resolve({ tasks: [makeTask()] })),
    } as unknown as AgentFactoryClient;
    const server = createServer(client);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(serverSide), mcp.connect(clientSide)]);
    expect(mcp.getServerVersion()?.name).toBe("codi-boxes");

    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).toContain("wait_for_task");
    const submit = tools.find((t) => t.name === "submit_task");
    expect(submit?.inputSchema.required).toEqual(["prompt", "repo"]);

    const result = await mcp.callTool({ name: "list_tasks", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toHaveProperty("tasks");

    const bad = await mcp.callTool({ name: "get_task", arguments: {} });
    expect(bad.isError).toBe(true);
    await mcp.close();
  });
});
