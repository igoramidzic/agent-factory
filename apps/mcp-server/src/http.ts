import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { serverWithTools } from "./server";
import { createIntakeTools, type IntakeClient } from "./tools";

/** One authenticated request per instance. No session, event stream or shared caller state. */
export async function handleMcpRequest(request: Request, body: unknown, client: IntakeClient) {
  const server = serverWithTools(createIntakeTools(client));
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request, { parsedBody: body });
  } finally {
    await server.close();
  }
}
