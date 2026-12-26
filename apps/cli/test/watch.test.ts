import { defaultContext, type AgentFactoryClient } from "@af/client";
import { ev, makeTask } from "@af/client/testing";
import type { EventDto } from "@af/core";
import { describe, expect, it, vi } from "vitest";
import { watchTask, type Terminal } from "../src/watch";

const ID = "aaaaaaaa-1111-4111-8111-111111111111";

function fakeClient(history: EventDto[], live: EventDto[], tasks: ReturnType<typeof makeTask>[]) {
  return {
    listEvents: vi.fn((_id: string, o?: { after?: number }) =>
      Promise.resolve({ events: history.filter((e) => e.seq > (o?.after ?? 0)) }),
    ),
    getTask: vi.fn(() => Promise.resolve(tasks.length > 1 ? tasks.shift() : tasks[0])),
    async *streamEvents(_id: string, o?: { signal?: AbortSignal }) {
      for (const e of live) yield e;
      if (!o?.signal?.aborted) await new Promise((r) => o?.signal?.addEventListener("abort", r));
    },
  } as unknown as AgentFactoryClient;
}

async function watch(
  client: AgentFactoryClient,
  options: { fromStart?: boolean; signal?: AbortSignal } = {},
) {
  const lines: string[] = [];
  const term: Terminal = {
    ctx: defaultContext,
    interactive: false,
    out: (line) => lines.push(line),
  };
  await watchTask(client, ID, term, {
    fromStart: true,
    signal: new AbortController().signal,
    ...options,
  });
  return lines;
}

describe("watchTask", () => {
  it("follows a chat to its end, then prints the outcome and how to go on", async () => {
    const client = fakeClient(
      [ev(1, "task.created")],
      [ev(2, "user.message", { text: "use tabs" }), ev(3, "task.completed", { summary: "Done." })],
      [makeTask(), makeTask({ status: "completed" })],
    );
    expect(await watch(client)).toEqual([
      "Task created",
      "You: use tabs",
      "Completed",
      "| Done.",
      "",
      "Task completed.",
      expect.stringContaining("af send aaaaaaaa"),
    ]);
  });

  it("shows what the agent had answered when the turn is cancelled", async () => {
    const said = (seq: number, text: string) =>
      ev(seq, "agent.message", { role: "author", messageId: "answer-1", text });
    const client = fakeClient(
      [said(1, "The tax is ")],
      [said(2, "20 %"), ev(3, "task.cancelled", { reason: "by request" })],
      [makeTask(), makeTask({ status: "cancelled" })],
    );
    const lines = await watch(client);
    expect(lines.slice(0, 2)).toEqual(["| The tax is 20 %", "Cancelled: by request"]);
  });

  it("detaches on Ctrl-C and leaves the task running", async () => {
    const interrupt = new AbortController();
    const client = fakeClient([], [], [makeTask()]);
    setTimeout(() => interrupt.abort(), 10);
    const lines = await watch(client, { signal: interrupt.signal });
    expect(lines.join("\n")).toContain("Detached.");
    expect(lines.join("\n")).toContain("af watch aaaaaaaa");
  });

  it("passes on any other failure", async () => {
    const client = fakeClient([], [], [makeTask()]);
    vi.spyOn(client, "getTask").mockRejectedValueOnce(new Error("offline"));
    await expect(watch(client)).rejects.toThrow("offline");
  });

  it("says that a task from before chats takes no more messages", async () => {
    const old = makeTask({ status: "completed", historyOnly: true });
    const lines = await watch(fakeClient([], [], [old]));
    expect(lines.at(-1)).toContain("takes no more messages");
    expect(lines.join("\n")).not.toContain("af send");
  });

  it("hides old history unless asked", async () => {
    const history = Array.from({ length: 30 }, (_, i) =>
      ev(i + 1, "task.log", { message: `m${i + 1}` }),
    );
    const client = fakeClient(history, [], [makeTask({ status: "completed" })]);
    const lines = await watch(client, { fromStart: false });
    expect(lines[0]).toContain("10 earlier events hidden");
    // Also right for `af resume` and the chat, which have no such option.
    expect(lines[0]).toContain("af watch aaaaaaaa --from-start");
    expect(lines).not.toContain("m10");
    expect(lines).toContain("m11");
    expect(lines).toContain("m30");
  });
});
