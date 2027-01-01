/** Our tools, as Claude Code asks for them over MCP. A call waits until our loop has its result. */

import type { IncomingMessage, ServerResponse } from "node:http";
import { SERVER, type Session } from "./session";

interface Rpc {
  id?: string | number;
  method: string;
  params?: {
    protocolVersion?: string;
    name?: string;
    _meta?: Record<string, unknown>;
  };
}

/** Answers one request of a session's process. */
export async function serveTools(
  session: Session,
  request: IncomingMessage,
  response: ServerResponse,
) {
  // It asks for a stream of news, and there are none.
  if (request.method !== "POST") return void response.writeHead(405).end();
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const { id, method, params = {} } = JSON.parse(Buffer.concat(chunks).toString()) as Rpc;
  if (id === undefined) return void response.writeHead(202).end();
  const reply = (body: object) =>
    void response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
  if (method === "initialize")
    return reply({
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: SERVER, version: "1" },
      },
    });
  if (method === "ping") return reply({ result: {} });
  if (method === "tools/list")
    return reply({
      result: {
        tools: session.list().map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
          // So that it calls several at once, as the model asked for them.
          annotations: { readOnlyHint: true },
        })),
      },
    });
  if (method === "tools/call") {
    const call = params._meta?.["claudecode/toolUseId"];
    const { text, isError } =
      typeof call === "string"
        ? await session.ask(call)
        : { text: "This version of Claude Code does not say which call it is.", isError: true };
    const result = { content: [{ type: "text", text }], isError };
    if (!session.takeChange()) return reply({ result });
    // New tools have to be there before the model goes on, so its result waits for them.
    const send = (body: object) =>
      response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", ...body })}\n\n`);
    response.writeHead(200, { "content-type": "text/event-stream" });
    send({ method: "notifications/tools/list_changed" });
    await session.lists();
    send({ id, result });
    return void response.end();
  }
  return reply({ error: { code: -32601, message: "Method not found" } });
}
