import type { AgentFactoryClient } from "@af/client";
import type { EventDto, InputRequestDto, ReplyRequest } from "@af/core";
import { describe, expect, it, vi } from "vitest";
import { defaultContext } from "@af/client";
import { watchTask, type Terminal } from "../src/watch";
import { ev, makeTask, repoQuestion } from "./fixtures";

function fakeClient(opts: {
  history: EventDto[];
  live: EventDto[];
  tasks: ReturnType<typeof makeTask>[];
}) {
  const tasks = [...opts.tasks];
  const replies: ReplyRequest[] = [];
  const client = {
    listEvents: vi.fn((_id: string, o?: { after?: number }) =>
      Promise.resolve({ events: opts.history.filter((e) => e.seq > (o?.after ?? 0)) }),
    ),
    getTask: vi.fn(() => Promise.resolve(tasks.length > 1 ? (tasks.shift() as never) : tasks[0])),
    reply: vi.fn((_id: string, request: ReplyRequest) => {
      replies.push(request);
      return Promise.resolve(makeTask());
    }),
    async *streamEvents() {
      for (const e of opts.live) yield e;
    },
  } as unknown as AgentFactoryClient;
  return { client, replies };
}

function terminal(answers: (string | null)[], interactive: boolean) {
  const lines: string[] = [];
  const term: Terminal = {
    ctx: defaultContext,
    interactive,
    out: (l) => lines.push(l),
    ask: () => Promise.resolve(answers.shift() ?? null),
  };
  return { term, lines };
}

const waiting = (q: InputRequestDto) => makeTask({ status: "awaiting_input", pendingInput: q });

describe("watchTask", () => {
  it("prints the exact reply hint and returns when not interactive", async () => {
    const { client } = fakeClient({
      history: [ev(1, "task.created")],
      live: [ev(2, "input.requested")],
      tasks: [makeTask(), waiting(repoQuestion)],
    });
    const { term, lines } = terminal([], false);
    await watchTask(client, "aaaaaaaa-1111", term, {
      fromStart: true,
      signal: new AbortController().signal,
    });
    const text = lines.join("\n");
    expect(text).toContain("1) PAY/ledger-api");
    expect(text).toContain("af reply aaaaaaaa 1");
  });

  it("prompts, sends the reply, keeps watching, and prints the outcome", async () => {
    const { client, replies } = fakeClient({
      history: [],
      live: [ev(1, "input.requested"), ev(2, "task.completed")],
      tasks: [
        makeTask(),
        waiting(repoQuestion),
        makeTask({ status: "running" }),
        makeTask({ status: "completed" }),
      ],
    });
    const { term, lines } = terminal(["2"], true);
    await watchTask(client, "aaaaaaaa-1111", term, {
      fromStart: true,
      signal: new AbortController().signal,
    });
    expect(replies).toEqual([{ inputId: "in-1", choice: "PAY/billing" }]);
    expect(lines.join("\n")).toContain("Task completed.");
  });

  it("re-asks on an invalid answer", async () => {
    const { client, replies } = fakeClient({
      history: [],
      live: [ev(1, "input.requested"), ev(2, "task.failed", { error: "x" })],
      tasks: [
        makeTask(),
        waiting(repoQuestion),
        makeTask(),
        makeTask({ status: "failed", error: "x" }),
      ],
    });
    const { term, lines } = terminal(["7", "1"], true);
    await watchTask(client, "aaaaaaaa-1111", term, {
      fromStart: true,
      signal: new AbortController().signal,
    });
    expect(lines.join("\n")).toContain("Option 7 does not exist");
    expect(replies[0]?.choice).toBe("PAY/ledger-api");
  });

  it("detaches on Ctrl-C while an answer waits for the worker", async () => {
    const controller = new AbortController();
    const fake = fakeClient({ history: [], live: [], tasks: [waiting(repoQuestion)] });
    // Ctrl-C right after the answer is sent, while the task still shows the question.
    const reply = vi.fn(() => {
      controller.abort();
      return Promise.resolve(makeTask());
    });
    const client = { ...fake.client, reply } as AgentFactoryClient;
    const { term, lines } = terminal(["1"], true);
    await watchTask(client, "aaaaaaaa-1111", term, { fromStart: true, signal: controller.signal });
    expect(lines.join("\n")).toContain("Detached.");
  });

  it("hides old history unless asked", async () => {
    const history = Array.from({ length: 30 }, (_, i) =>
      ev(i + 1, "task.log", { message: `m${i + 1}` }),
    );
    const { client } = fakeClient({
      history,
      live: [],
      tasks: [makeTask({ status: "completed" })],
    });
    const { term, lines } = terminal([], false);
    await watchTask(client, "aaaaaaaa-1111", term, {
      fromStart: false,
      signal: new AbortController().signal,
    });
    expect(lines.join("\n")).toContain("10 earlier events hidden");
    expect(lines.some((l) => l === "m10")).toBe(false);
    expect(lines.some((l) => l === "m11")).toBe(true);
    expect(lines.some((l) => l === "m30")).toBe(true);
  });
});
