import { ApiError, defaultContext, type AgentFactoryClient } from "@af/client";
import { ev, makeTask } from "@af/client/testing";
import type { CreateTaskRequest, EventDto, SendMessageRequest, TaskDetailDto } from "@af/core";
import { describe, expect, it, vi } from "vitest";
import { PROMPT, runSession, type SessionIo, type StartWith } from "../src/session";

const ID = "aaaaaaaa-1111-4111-8111-111111111111";
const OTHER = "bbbbbbbb-2222-4222-8222-222222222222";

interface Round {
  events: EventDto[];
  end: TaskDetailDto;
  /** Awaited before the last event, to keep the task "running" while the test types. */
  hold?: Promise<void>;
}

/** `rounds` are consumed one per stream; the task becomes `end` when its last event is read. */
function fakeClient(start: TaskDetailDto | null, rounds: Round[], history: EventDto[] = []) {
  let current = start ?? makeTask({ status: "queued" });
  const afters: number[] = [];
  const messages: SendMessageRequest[] = [];
  const created: CreateTaskRequest[] = [];
  const queued = () => makeTask({ id: current.id, status: "queued" });
  const client = {
    getTask: vi.fn(() => Promise.resolve(current)),
    createTask: vi.fn((request: CreateTaskRequest) => {
      created.push(request);
      current = makeTask({ status: "queued" });
      return Promise.resolve(current);
    }),
    listTasks: vi.fn(() =>
      Promise.resolve({
        tasks: [makeTask({ id: OTHER, title: "Other task", status: "completed" }), makeTask()],
      }),
    ),
    listEvents: vi.fn((_id: string, o?: { after?: number }) =>
      Promise.resolve({ events: history.filter((e) => e.seq > (o?.after ?? 0)) }),
    ),
    async *streamEvents(_id: string, o?: { after?: number }) {
      afters.push(o?.after ?? 0);
      const round = rounds.shift();
      if (!round) return;
      for (const e of round.events) {
        if (e.seq <= (o?.after ?? 0)) continue;
        const last = e === round.events[round.events.length - 1];
        if (last) {
          await round.hold;
          current = round.end;
        }
        yield e;
      }
    },
    sendMessage: vi.fn((_id: string, m: SendMessageRequest) => {
      messages.push(m);
      // A message to a working task leaves it as it is.
      if (current.status !== "running") current = queued();
      return Promise.resolve(current);
    }),
    deleteTask: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => {
      current = makeTask({ status: "cancelled" });
      return Promise.resolve(current);
    }),
    catalog: vi.fn(() => Promise.resolve({ tlas: [] })),
  };
  return {
    client: client as unknown as AgentFactoryClient,
    fake: client,
    afters,
    messages,
    created,
  };
}

/** A terminal the test types into, line by line, whenever it is ready. */
function scriptedIo() {
  const out: string[] = [];
  const prompts: string[] = [];
  const queue: (string | null)[] = [];
  let wake: (() => void) | null = null;
  const io: SessionIo = {
    write: (text) => void out.push(text),
    prompt: (text) => void prompts.push(text),
    lines: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
          const line = queue.shift();
          if (line === null || line === undefined) return;
          yield line;
        }
      },
    },
    close: () => undefined,
  };
  const text = () => out.join("\n");
  return {
    io,
    out,
    prompts,
    text,
    type(line: string | null) {
      queue.push(line);
      wake?.();
      wake = null;
    },
    /** Waits until the output contains `needle`. */
    async sees(needle: string) {
      for (let i = 0; i < 200 && !text().includes(needle); i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(text()).toContain(needle);
    },
  };
}

function start(client: AgentFactoryClient, io: SessionIo, how: StartWith) {
  return runSession({ client, ctx: defaultContext, io }, how);
}

function gate() {
  let open = () => undefined as void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

const done = makeTask({ status: "completed" });

describe("chat session", () => {
  it("waits for a repository after the first line and follows it to the end", async () => {
    const { client, created, afters } = fakeClient(null, [
      {
        events: [ev(1, "task.created"), ev(2, "task.completed", { summary: "Retry added." })],
        end: done,
      },
    ]);
    const term = scriptedIo();
    const session = start(client, term.io, { kind: "none" });
    await term.sees("Describe a task to start one");
    expect(term.prompts).toEqual(["af › "]);

    term.type("In PAY/ledger-api, add retry to the client");
    await term.sees("Choose a repository");
    expect(created).toEqual([]);
    term.type("PAY/ledger-api");
    await term.sees("Task completed.");
    expect(created).toEqual([
      { prompt: "In PAY/ledger-api, add retry to the client", repo: "PAY/ledger-api" },
    ]);
    expect(afters).toEqual([0]);
    expect(term.text()).toContain("| Retry added.");
    // The prompt stays the same whatever the task is doing.
    expect(new Set(term.prompts)).toEqual(new Set([PROMPT]));

    term.type(null);
    await session;
    expect(term.text()).toContain("af resume aaaaaaaa");
  });

  it("steers a running task with what is typed, while its events keep coming", async () => {
    const release = gate();
    const { client, messages, afters } = fakeClient(makeTask({ status: "running" }), [
      {
        events: [
          ev(1, "agent.tool", { role: "author", tool: "bash", summary: "npm test" }),
          ev(2, "user.message", { text: "use tabs", steer: true }),
          ev(3, "task.completed", { summary: "Done, with tabs." }),
        ],
        end: done,
        hold: release.opened,
      },
    ]);
    const term = scriptedIo();
    const session = start(client, term.io, { kind: "open", taskId: ID });
    await term.sees("npm test");

    term.type("use tabs");
    await term.sees("Sent. The agent reads it at its next step.");
    expect(messages).toEqual([{ text: "use tabs" }]);
    expect(term.text()).not.toContain("Task completed.");

    release.open();
    await term.sees("Task completed.");
    // The same stream carried on: steering does not restart following.
    expect(afters).toEqual([0]);
    expect(term.text().match(/Task completed\./g)).toHaveLength(1);
    term.type("/exit");
    await session;
  });

  it("sends a follow-up to a finished task and follows the new turn", async () => {
    // It was given a repository after it started.
    const chat = { scopeVersion: 1, execute: true, edit: true, images: false };
    const { client, messages, afters } = fakeClient(
      { ...done, chat },
      [
        {
          events: [
            ev(3, "user.message", { text: "add a test" }),
            ev(4, "task.completed", { summary: "Test added." }),
          ],
          end: done,
        },
      ],
      [ev(1, "task.created"), ev(2, "task.completed", { summary: "Added retry." })],
    );
    const term = scriptedIo();
    const session = start(client, term.io, { kind: "open", taskId: ID });
    await term.sees("Type a follow-up to continue");

    term.type("add a test");
    await term.sees("| Test added.");
    expect(messages).toEqual([{ text: "add a test", scopeVersion: 1 }]);
    expect(term.text()).toContain("Sent. The task starts its next turn.");
    expect(term.text()).toContain("You: add a test");
    expect(afters).toEqual([2]);
    term.type("/exit");
    await session;
  });

  it("lists, opens and starts tasks, and handles the other commands", async () => {
    const { client, fake, created } = fakeClient(done, [
      { events: [ev(9, "task.completed")], end: done },
    ]);
    const term = scriptedIo();
    const session = start(client, term.io, { kind: "pick" });
    await term.sees("Open one with /open <number>.");
    expect(term.text()).toContain(" 1) ");

    term.type("/open 2");
    await term.sees("Type a follow-up to continue");
    term.type("/status");
    await term.sees("Add retry to ledger client");
    term.type("/open 7");
    await term.sees("There is no task 7");
    term.type("/bogus");
    await term.sees("Unknown command /bogus");
    term.type("/help");
    await term.sees("/cancel");
    term.type("/repos");
    await vi.waitFor(() => expect(fake.catalog).toHaveBeenCalled());

    term.type("/cancel");
    await term.sees("is now cancelled");
    expect(fake.cancel).toHaveBeenCalledTimes(1);

    term.type("/new");
    await term.sees("Describe the task to start it.");
    term.type("/status");
    await term.sees("No task is open.");
    term.type("/new Fix the flaky test");
    await term.sees("Choose a repository");
    term.type("PAY/billing");
    await vi.waitFor(() =>
      expect(created).toEqual([{ prompt: "Fix the flaky test", repo: "PAY/billing" }]),
    );

    term.type("/quit");
    await session;
  });

  it("asks for the repository again when the one named cannot be used", async () => {
    const f = fakeClient(null, [{ events: [ev(1, "task.completed")], end: done }]);
    f.fake.createTask.mockRejectedValueOnce(
      new ApiError(422, "invalid", 'There is no repository "ledgr".'),
    );
    const term = scriptedIo();
    const session = start(f.client, term.io, { kind: "none" });
    term.type("Add retries");
    await term.sees("Choose a repository");
    term.type("ledgr");
    await term.sees('There is no repository "ledgr".');
    term.type("PAY/ledger");
    await term.sees("Task completed.");
    expect(f.created).toEqual([{ prompt: "Add retries", repo: "PAY/ledger" }]);
    term.type("/exit");
    await session;
  });

  it("reports a cancelled task once, however its last events cross with the request", async () => {
    const release = gate();
    const cancelled = makeTask({ status: "cancelled" });
    const { client, afters } = fakeClient(makeTask({ status: "running" }), [
      {
        events: [ev(1, "task.log", { message: "Working" }), ev(2, "task.cancelled")],
        end: cancelled,
        hold: release.opened,
      },
    ]);
    const term = scriptedIo();
    const session = start(client, term.io, { kind: "submit", request: { prompt: "x", repo: "y" } });
    await term.sees("Working");
    term.type("/cancel");
    await term.sees("is now cancelled");
    release.open();
    await term.sees("Type a follow-up to continue");
    term.type("/exit");
    await session;
    expect(term.text().match(/Task cancelled\./g)).toHaveLength(1);
    expect(afters).toEqual([0]);
  });

  it("opens a task by its id with the end of its history, and says when its events are lost", async () => {
    const history = Array.from({ length: 25 }, (_, i) =>
      ev(i + 1, "task.log", { message: `m${i + 1}.` }),
    );
    const f = fakeClient(makeTask({ status: "running" }), [], history);
    f.fake.listTasks.mockResolvedValueOnce({ tasks: [] });
    f.fake.streamEvents = async function* () {
      yield await Promise.reject<EventDto>(new Error("connection reset"));
    };
    const term = scriptedIo();
    const session = start(f.client, term.io, { kind: "pick" });
    await term.sees("No tasks yet.");
    term.type("/open");
    await term.sees("Usage: /open");
    term.type("/open " + OTHER.slice(0, 6));
    await term.sees("5 earlier events hidden");
    await term.sees("Lost the task's event stream: connection reset. /open it to retry.");
    expect(term.text()).not.toContain("m5.");
    expect(term.text()).toContain("m6.");
    expect(f.fake.listEvents).toHaveBeenCalledWith(OTHER, expect.anything());
    term.type("/tasks");
    await term.sees("Open one with /open <number>.");
    term.type("/exit");
    await session;
  });

  it("shows the server's error and keeps going", async () => {
    const f = fakeClient(done, []);
    f.fake.sendMessage.mockRejectedValueOnce(
      new ApiError(409, "conflict", "This task is being cancelled."),
    );
    const term = scriptedIo();
    const session = start(f.client, term.io, { kind: "open", taskId: ID });
    await term.sees("Type a follow-up to continue");
    term.type("hello");
    await term.sees("This task is being cancelled.");
    term.type("/exit");
    await session;
    expect(term.prompts.length).toBeGreaterThanOrEqual(2);
  });
});
