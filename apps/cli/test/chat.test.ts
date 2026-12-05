import { ApiError, defaultContext, type AgentFactoryClient } from "@af/client";
import type { EventDto, ReplyRequest, SendMessageRequest, TaskDetailDto } from "@af/core";
import { describe, expect, it, vi } from "vitest";
import { chatLoop, type ChatIo } from "../src/chat";
import { ev, escalation, makeTask, repoQuestion } from "./fixtures";

interface Round {
  events: EventDto[];
  end: TaskDetailDto;
}

/** `rounds` are consumed one per stream; the task becomes `end` when the stream is read. */
function fakeClient(start: TaskDetailDto, rounds: Round[], history: EventDto[] = []) {
  let current = start;
  const afters: number[] = [];
  const replies: ReplyRequest[] = [];
  const messages: SendMessageRequest[] = [];
  const queued = makeTask({ status: "queued" });
  const reply = vi.fn((_id: string, r: ReplyRequest) => {
    replies.push(r);
    current = queued;
    return Promise.resolve(queued);
  });
  const sendMessage = vi.fn((_id: string, m: SendMessageRequest) => {
    messages.push(m);
    current = queued;
    return Promise.resolve(queued);
  });
  const cancel = vi.fn(() => {
    current = makeTask({ status: "cancelled" });
    return Promise.resolve(current);
  });
  const client = {
    getTask: vi.fn(() => Promise.resolve(current)),
    listEvents: vi.fn((_id: string, o?: { after?: number }) =>
      Promise.resolve({ events: history.filter((e) => e.seq > (o?.after ?? 0)) }),
    ),
    async *streamEvents(_id: string, o?: { after?: number }) {
      afters.push(o?.after ?? 0);
      const round = rounds.shift();
      if (!round) return;
      for (const e of round.events) {
        if (e.seq <= (o?.after ?? 0)) continue;
        if (e === round.events[round.events.length - 1]) current = round.end;
        yield e;
      }
    },
    reply,
    sendMessage,
    cancel,
  } as unknown as AgentFactoryClient;
  return { client, afters, replies, messages, reply, sendMessage, cancel };
}

function io(inputs: (string | null)[]) {
  const out: string[] = [];
  const prompts: string[] = [];
  const chatIo: ChatIo = {
    readLine: (p) => {
      prompts.push(p);
      return Promise.resolve(inputs.length > 0 ? (inputs.shift() ?? null) : null);
    },
    write: (t) => out.push(t),
  };
  return { chatIo, out, prompts, text: () => out.join("\n") };
}

const run = (client: AgentFactoryClient, chatIo: ChatIo, extra: { after?: number } = {}) =>
  chatLoop({
    client,
    taskId: "aaaaaaaa-1111-4111-8111-111111111111",
    ctx: defaultContext,
    io: chatIo,
    signal: new AbortController().signal,
    settleMs: 0,
    ...extra,
  });

const waiting = (q: typeof repoQuestion) => makeTask({ status: "awaiting_input", pendingInput: q });
const done = makeTask({ status: "completed" });

describe("chatLoop", () => {
  it("sends a reply when the task is awaiting input, then follows on", async () => {
    const { client, replies, afters } = fakeClient(
      waiting(repoQuestion),
      [{ events: [ev(5, "task.completed", { summary: "All done." })], end: done }],
      [ev(4, "input.requested")],
    );
    const { chatIo, text } = io(["2", "/exit"]);
    await run(client, chatIo, { after: 4 });
    expect(replies).toEqual([{ inputId: "in-1", choice: "PAY/billing" }]);
    expect(afters).toEqual([4]);
    expect(text()).toContain("Which repo did you mean?");
    expect(text()).toContain("| All done.");
    expect(text()).toContain("Task completed.");
    expect(text()).toContain("af resume aaaaaaaa");
  });

  it("accepts escalation flags typed inline", async () => {
    const { client, replies } = fakeClient(waiting(escalation), [
      { events: [ev(2, "task.completed")], end: done },
    ]);
    const { chatIo } = io(['--fix R1-F1 --accept R2-F1,V-abc --note "be careful"', "/exit"]);
    await run(client, chatIo);
    expect(replies[0]).toEqual({
      inputId: "in-2",
      decisions: [
        { findingId: "R1-F1", decision: "fix" },
        { findingId: "R2-F1", decision: "accept" },
        { findingId: "V-abc", decision: "accept" },
      ],
      text: "be careful",
    });
    const second = fakeClient(waiting(escalation), [
      { events: [ev(2, "task.cancelled")], end: done },
    ]);
    await run(second.client, io(["--abandon", "/exit"]).chatIo);
    expect(second.replies[0]).toEqual({ inputId: "in-2", choice: "abandon" });
  });

  it("re-prompts on an invalid answer without calling the server", async () => {
    const { client, replies } = fakeClient(waiting(repoQuestion), []);
    const { chatIo, text, prompts } = io(["9", "/exit"]);
    await run(client, chatIo);
    expect(replies).toEqual([]);
    expect(text()).toContain("Option 9 does not exist");
    expect(prompts).toHaveLength(2);
  });

  it("sends a follow-up when completed and follows again after the last seen seq", async () => {
    const { client, messages, afters } = fakeClient(makeTask(), [
      {
        events: [ev(1, "task.created"), ev(2, "task.completed", { summary: "Added retry." })],
        end: done,
      },
      {
        events: [
          ev(3, "user.message", { text: "add a test" }),
          ev(4, "task.completed", { summary: "Test added." }),
        ],
        end: done,
      },
    ]);
    const { chatIo, text } = io(["add a test", "/exit"]);
    await run(client, chatIo);
    expect(messages).toEqual([{ text: "add a test" }]);
    expect(afters).toEqual([0, 2]);
    expect(text()).toContain("You: add a test");
    expect(text()).toContain("| Test added.");
  });

  it("leaves on /exit, /quit and EOF without sending anything", async () => {
    for (const input of [["/exit"], ["/quit"], [null]]) {
      const { client, messages, replies } = fakeClient(done, []);
      const { chatIo, text } = io(input);
      await run(client, chatIo);
      expect(messages).toEqual([]);
      expect(replies).toEqual([]);
      expect(text()).toContain("af resume aaaaaaaa");
    }
  });

  it("ignores empty lines and prints status and help", async () => {
    const { client, messages } = fakeClient(done, []);
    const { chatIo, text } = io(["", "   ", "/status", "/help", "/bogus", "/exit"]);
    await run(client, chatIo);
    expect(messages).toEqual([]);
    expect(text()).toContain("Add retry to ledger client");
    expect(text()).toContain("/cancel");
    expect(text()).toContain("Unknown command /bogus");
  });

  it("prints the server's message on a 409 or 422 and prompts again", async () => {
    const f = fakeClient(done, []);
    f.sendMessage.mockRejectedValueOnce(new ApiError(409, "conflict", "Task is still running."));
    const { chatIo, text, prompts } = io(["hello", "/exit"]);
    await run(f.client, chatIo);
    expect(text()).toContain("Task is still running.");
    expect(prompts).toHaveLength(2);

    const g = fakeClient(waiting(repoQuestion), []);
    g.reply.mockRejectedValueOnce(
      new ApiError(422, "unprocessable", "That repo is not available."),
    );
    const second = io(["1", "/exit"]);
    await run(g.client, second.chatIo);
    expect(second.text()).toContain("That repo is not available.");
    expect(second.prompts).toHaveLength(2);
  });

  it("/cancel cancels a waiting task and then shows the outcome", async () => {
    const { client, cancel } = fakeClient(waiting(repoQuestion), []);
    const { chatIo, text } = io(["/cancel", "/exit"]);
    await run(client, chatIo);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Task cancelled.");
  });

  it("does not cancel a task that is not waiting", async () => {
    const { client, cancel } = fakeClient(done, []);
    const { chatIo, text } = io(["/cancel", "/exit"]);
    await run(client, chatIo);
    expect(cancel).not.toHaveBeenCalled();
    expect(text()).toContain("Nothing to cancel");
  });

  it("detaches on abort while the task runs, with the resume command, without cancelling", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const client = {
      getTask: vi.fn(() => Promise.resolve(makeTask())),
      listEvents: vi.fn(() => Promise.resolve({ events: [] })),
      streamEvents: () => {
        controller.abort();
        return (async function* (): AsyncGenerator<EventDto> {
          await Promise.resolve();
          yield* [];
        })();
      },
      cancel,
    } as unknown as AgentFactoryClient;
    const { chatIo, text, prompts } = io([]);
    await chatLoop({
      client,
      taskId: "aaaaaaaa-1111-4111-8111-111111111111",
      ctx: defaultContext,
      io: chatIo,
      signal: controller.signal,
    });
    expect(text()).toContain("Detached");
    expect(text()).toContain("af resume aaaaaaaa");
    expect(prompts).toEqual([]);
    expect(cancel).not.toHaveBeenCalled();
  });
});
