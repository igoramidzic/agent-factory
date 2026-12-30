import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { EventDto } from "@af/core";
import { onTestFinished } from "vitest";
import { createClient } from "../src";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** A server that answers like this until the test ends, and a client of it that retries at once. */
export async function serve(handler: Handler) {
  const requests: {
    method: string;
    path: string;
    headers: IncomingMessage["headers"];
    body: string;
  }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers, body });
      handler(req, res);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const stream = { initialDelayMs: 5, maxDelayMs: 20 };
  return { url, requests, client: createClient({ baseUrl: url, token: "t", stream }) };
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function sse(res: ServerResponse): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(": ping\n\n");
}

export function writeEvent(res: ServerResponse, e: EventDto): void {
  res.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
}
