import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeServer {
  url: string;
  requests: { method: string; path: string; headers: IncomingMessage["headers"]; body: string }[];
  close(): Promise<void>;
}

export type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;

export async function startServer(handler: Handler): Promise<FakeServer> {
  const requests: FakeServer["requests"] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers, body });
      handler(req, res, body);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function sse(res: ServerResponse): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(": ping\n\n");
}

export function task(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    title: "Add a thing",
    requester: { displayName: "Ada" },
    mine: true,
    prompt: "add a thing",
    status: "running",
    phase: "implement",
    tla: "PAY",
    repo: "ledger-api",
    repoSlug: "acme/ledger-api",
    result: null,
    error: null,
    reviewRounds: 0,
    turns: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    pendingInput: null,
    ...overrides,
  };
}

export function event(seq: number, type: string, payload: Record<string, unknown> = {}) {
  return {
    seq,
    taskId: "11111111-1111-1111-1111-111111111111",
    type,
    payload,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

export function writeEvent(res: ServerResponse, e: ReturnType<typeof event>): void {
  res.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
}
