import { createClient, resolveCredentials } from "@af/client";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server";

// stdout carries JSON-RPC frames; anything else written there corrupts the protocol.
const log = (message: string) => process.stderr.write(`agent-factory-mcp: ${message}\n`);

async function main(): Promise<void> {
  const credentials = await resolveCredentials();
  const server = createServer(createClient(credentials));
  await server.connect(new StdioServerTransport());
  log(`ready (API ${credentials.baseUrl})`);
}

main().catch((error: unknown) => {
  log(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
