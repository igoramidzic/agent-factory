import type { ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createClient, followTask } from "../src";
import type { EventDto } from "@af/core";
import { event, json, sse, startServer, task, writeEvent, type FakeServer } from "./helpers";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const ID = "11111111-1111-1111-1111-111111111111";
const tuning = { initialDelayMs: 5, maxDelayMs: 20 };

function route(opts: {
  statuses: string[];
  stream: (res: ServerResponse) => void;
  events?: ReturnType<typeof event>[];
}) {
  return startServer((req, res) => {
    const path = req.url ?? "";
    if (path.includes("/events/stream")) {
      sse(res);
      return opts.stream(res);
    }
    if (path.includes("/events")) return json(res, 200, { events: opts.events ?? [] });
    const status = opts.statuses.length > 1 ? opts.statuses.shift() : opts.statuses[0];
    const pendingInput =
      status === "awaiting_input"
        ? {
            id: "i1",
            kind: "repo_confirmation",
            question: "Which repo?",
            options: [],
            details: null,
            status: "pending",
            createdAt: "2026-01-01T00:00:00.000Z",
          }
        : null;
    json(res, 200, task({ status, pendingInput }));
  });
}

describe("followTask", () => {
  it("stops at awaiting_input", async () => {
    server = await route({
      statuses: ["running", "awaiting_input"],
      stream: (res) => {
        writeEvent(res, event(1, "step.started"));
        writeEvent(res, event(2, "input.requested"));
      },
    });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const seen: EventDto[] = [];
    const result = await followTask(client, ID, { onEvent: (e) => seen.push(e) });
    expect(result.status).toBe("awaiting_input");
    expect(result.pendingInput?.id).toBe("i1");
    expect(seen.map((e) => e.seq)).toEqual([1, 2]);
  });

  it("stops at a terminal state", async () => {
    server = await route({
      statuses: ["running", "completed"],
      stream: (res) => {
        writeEvent(res, event(1, "step.started"));
        writeEvent(res, event(2, "task.completed"));
      },
    });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const result = await followTask(client, ID, { onEvent: () => undefined });
    expect(result.status).toBe("completed");
  });

  it("ignores a stale input.requested whose question was already answered", async () => {
    server = await route({
      // initial check, then confirm after stale event (already running), then confirm after the end.
      statuses: ["running", "running", "failed"],
      stream: (res) => {
        writeEvent(res, event(1, "input.requested"));
        writeEvent(res, event(2, "input.answered"));
        writeEvent(res, event(3, "task.failed"));
      },
    });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const seen: number[] = [];
    const result = await followTask(client, ID, { onEvent: (e) => seen.push(e.seq) });
    expect(result.status).toBe("failed");
    expect(seen).toEqual([1, 2, 3]);
  });

  it("returns immediately, replaying remaining events, when already stopped", async () => {
    server = await route({
      statuses: ["cancelled"],
      stream: () => {
        throw new Error("should not stream");
      },
      events: [event(5, "task.cancelled")],
    });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const seen: number[] = [];
    const result = await followTask(client, ID, { after: 4, onEvent: (e) => seen.push(e.seq) });
    expect(result.status).toBe("cancelled");
    expect(seen).toEqual([5]);
  });

  it("rejects with AbortError when the abort came before the stream was opened", async () => {
    server = await route({ statuses: ["running"], stream: () => undefined });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const abort = new AbortController();
    abort.abort();
    await expect(
      followTask(client, ID, { signal: abort.signal, onEvent: () => undefined }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects with AbortError when the caller aborts", async () => {
    server = await route({ statuses: ["running"], stream: () => undefined });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 30);
    await expect(
      followTask(client, ID, { signal: abort.signal, onEvent: () => undefined }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
