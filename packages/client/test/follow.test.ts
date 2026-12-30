import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { followTask } from "../src";
import type { EventDto, TaskDto } from "@af/core";
import { ev, makeTask } from "./fixtures";
import { json, serve, sse, writeEvent } from "./helpers";

const ID = "11111111-1111-1111-1111-111111111111";

function route(opts: {
  statuses: TaskDto["status"][];
  stream: (res: ServerResponse) => void;
  events?: EventDto[];
}) {
  return serve((req, res) => {
    const path = req.url ?? "";
    if (path.includes("/events/stream")) {
      sse(res);
      return opts.stream(res);
    }
    if (path.includes("/events")) return json(res, 200, { events: opts.events ?? [] });
    const status = opts.statuses.length > 1 ? opts.statuses.shift()! : opts.statuses[0]!;
    json(res, 200, makeTask({ status }));
  });
}

describe("followTask", () => {
  it("stops at a terminal state", async () => {
    const { client } = await route({
      statuses: ["running", "completed"],
      stream: (res) => {
        writeEvent(res, ev(1, "step.started"));
        writeEvent(res, ev(2, "task.completed"));
      },
    });
    const result = await followTask(client, ID, { onEvent: () => undefined });
    expect(result.status).toBe("completed");
  });

  it("ignores the end of an earlier turn when a follow-up already started the next one", async () => {
    const { client } = await route({
      // At the start, after the old turn's end (already running again), and after the new one's.
      statuses: ["running", "running", "failed"],
      stream: (res) => {
        writeEvent(res, ev(1, "task.completed"));
        writeEvent(res, ev(2, "user.message"));
        writeEvent(res, ev(3, "task.failed"));
      },
    });
    const seen: number[] = [];
    const result = await followTask(client, ID, { onEvent: (e) => seen.push(e.seq) });
    expect(result.status).toBe("failed");
    expect(seen).toEqual([1, 2, 3]);
  });

  it("replays what is left of a task that stopped", async () => {
    const { client } = await route({
      statuses: ["cancelled"],
      stream: () => {
        throw new Error("should not stream");
      },
      events: [ev(5, "task.cancelled")],
    });
    const seen: number[] = [];
    const result = await followTask(client, ID, { after: 4, onEvent: (e) => seen.push(e.seq) });
    expect(result.status).toBe("cancelled");
    expect(seen).toEqual([5]);
  });

  it("rejects with AbortError when the abort came before the stream was opened", async () => {
    const { client } = await route({ statuses: ["running"], stream: () => undefined });
    const abort = new AbortController();
    abort.abort();
    await expect(
      followTask(client, ID, { signal: abort.signal, onEvent: () => undefined }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects with AbortError when the caller aborts", async () => {
    const { client } = await route({ statuses: ["running"], stream: () => undefined });
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 30);
    await expect(
      followTask(client, ID, { signal: abort.signal, onEvent: () => undefined }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
