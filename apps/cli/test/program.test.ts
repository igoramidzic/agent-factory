import { Readable } from "node:stream";
import type * as AfClient from "@af/client";
import type { AgentFactoryClient } from "@af/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsageError } from "../src/errors";
import { escalation, ev, makeTask } from "./fixtures";

const fake = {
  createTask: vi.fn(() => Promise.resolve(makeTask({ status: "queued" }))),
  sendMessage: vi.fn(() => Promise.resolve(makeTask({ status: "queued" }))),
  listEvents: vi.fn<AgentFactoryClient["listEvents"]>(async () => ({ events: [] })),
  getTask: vi.fn(() => Promise.resolve(makeTask())),
  listTasks: vi.fn<AgentFactoryClient["listTasks"]>(async () => ({ tasks: [] })),
  deleteTask: vi.fn<AgentFactoryClient["deleteTask"]>(async () => undefined),
  reply: vi.fn<AgentFactoryClient["reply"]>(async () => makeTask({ status: "queued" })),
};

vi.mock("@af/client", async (importOriginal) => ({
  ...(await importOriginal<typeof AfClient>()),
  resolveConnection: () => Promise.resolve({ baseUrl: "http://x", token: "t" }),
  createClient: () => fake as unknown as AgentFactoryClient,
}));

const { buildProgram } = await import("../src/program");

const run = (...args: string[]) => buildProgram().parseAsync(["node", "af", ...args]);

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("af delete", () => {
  it("requires an explicit target and rejects mixed selection even with --yes", async () => {
    await expect(run("delete", "--yes")).rejects.toBeInstanceOf(UsageError);
    await expect(run("delete", "aaaaaa", "--stopped", "--yes")).rejects.toBeInstanceOf(UsageError);
    expect(fake.listTasks).not.toHaveBeenCalled();
    expect(fake.deleteTask).not.toHaveBeenCalled();
  });

  it("previews all pages and deletes only tasks that have been inactive longer than the cutoff", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.useFakeTimers({ now: new Date("2026-01-10T12:00:00Z") });
    const recent = Array.from({ length: 200 }, (_, i) =>
      makeTask({ id: String(i), status: "completed", updatedAt: "2026-01-03T12:00:00Z" }),
    );
    const old = makeTask({ status: "failed", title: "Old task" });
    const selection = ["delete", "--stopped", "--older-than", "7d"];
    const pages = () =>
      fake.listTasks
        .mockResolvedValueOnce({ tasks: recent })
        .mockResolvedValueOnce({ tasks: [old] });
    pages();
    await run(...selection);
    expect(fake.listTasks).toHaveBeenNthCalledWith(2, {
      limit: 200,
      status: "completed,failed,cancelled",
      before: recent.at(-1)!.createdAt,
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Old task"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("1 task(s) would be deleted"));
    expect(fake.deleteTask).not.toHaveBeenCalled();

    pages();
    await run(...selection, "--yes");
    expect(fake.deleteTask).toHaveBeenCalledExactlyOnceWith(old.id);
  });

  it("continues after a failed deletion but reports incomplete work", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const first = makeTask({ status: "failed" });
    const second = makeTask({ id: "bbbbbbbb-1111-4111-8111-111111111111", status: "failed" });
    fake.getTask.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    fake.deleteTask.mockRejectedValueOnce(new Error("offline"));
    await expect(run("delete", first.id, second.id)).rejects.toThrow("1 task(s)");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("offline"));
    expect(fake.deleteTask).toHaveBeenLastCalledWith(second.id);
  });
});

describe("af reply", () => {
  it("prevents stale or incomplete answers and binds valid decisions to the current input", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const task = makeTask({ status: "awaiting_input", pendingInput: escalation });
    await expect(run("reply", task.id, "--fix-all")).rejects.toThrow(/not waiting/);
    fake.getTask.mockResolvedValueOnce(task).mockResolvedValueOnce(task);
    await expect(run("reply", task.id, "--fix", "R1-F1")).rejects.toBeInstanceOf(UsageError);
    expect(fake.reply).not.toHaveBeenCalled();

    await run("reply", task.id, "--fix-all", "--note", "Keep the tests");
    expect(fake.reply).toHaveBeenCalledExactlyOnceWith(task.id, {
      inputId: escalation.id,
      choice: "fix_all",
      text: "Keep the tests",
    });
  });
});

describe("task reporting", () => {
  it("keeps list and status output machine-readable and resolves a unique task prefix", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const finished = makeTask({ status: "completed" });
    fake.listTasks
      .mockResolvedValueOnce({ tasks: [finished] })
      .mockResolvedValueOnce({ tasks: [finished] });
    fake.getTask.mockResolvedValueOnce(finished);
    await run("ls", "--status", "completed", "--all", "--json");
    expect(fake.listTasks).toHaveBeenCalledWith({ status: "completed", limit: 200 });
    await run("status", finished.id.slice(0, 8), "--json");
    expect(fake.getTask).toHaveBeenCalledWith(finished.id);
    expect(log.mock.calls.map(([text]) => JSON.parse(String(text)) as unknown)).toEqual([
      [finished],
      finished,
    ]);
  });

  it("resumes a follow-up after the previous turn and releases the interrupt handler", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const finished = makeTask({ status: "completed" });
    const interrupts = process.listenerCount("SIGINT");
    fake.getTask.mockResolvedValueOnce(finished).mockResolvedValueOnce(finished);
    fake.listEvents
      .mockResolvedValueOnce({ events: [ev(123, "task.completed")] })
      .mockResolvedValueOnce({ events: [ev(124, "task.log", { message: "new turn" })] });
    await run("send", finished.id, "check again");
    expect(fake.listEvents).toHaveBeenLastCalledWith(finished.id, { after: 123, limit: 500 });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("new turn"));
    expect(process.listenerCount("SIGINT")).toBe(interrupts);

    fake.listEvents.mockRejectedValueOnce(new Error("offline"));
    await expect(run("watch", finished.id, "--from-start")).rejects.toThrow("offline");
    expect(process.listenerCount("SIGINT")).toBe(interrupts);
  });
});

describe("af submit", () => {
  it("requires a repository even when the prompt names one", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(run("submit", "Fix PAY/ledger", "--no-watch")).rejects.toThrow(/--repo/);
    expect(fake.createTask).not.toHaveBeenCalled();
  });

  it("submits a private chat against the selected base", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await run(
      "submit",
      "fix",
      "the",
      "bug",
      "--repo",
      "PAY/ledger",
      "--base",
      "release",
      "--no-watch",
    );
    expect(fake.createTask).toHaveBeenCalledWith({
      prompt: "fix the bug",
      repo: "PAY/ledger",
      baseBranch: "release",
    });
  });

  it("rejects retired background task options", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(
      run("submit", "x", "--repo", "PAY/ledger", "--pr", "42", "--no-watch"),
    ).rejects.toThrow();
    await expect(
      run("submit", "x", "--repo", "PAY/ledger", "--max-rounds", "2", "--no-watch"),
    ).rejects.toThrow();
    expect(fake.createTask).not.toHaveBeenCalled();
  });
});

describe("af send", () => {
  it("sends the joined text and returns with --no-watch", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const id = "aaaaaaaa-1111-4111-8111-111111111111";
    await run("send", id, "please", "add", "tests", "--no-watch");
    expect(fake.sendMessage).toHaveBeenCalledWith(id, { text: "please add tests" });
  });

  it("says when the message steers a task that is still working", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    fake.getTask.mockResolvedValueOnce(makeTask({ status: "running" }));
    await run("send", "aaaaaaaa-1111-4111-8111-111111111111", "use", "tabs", "--no-watch");
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("reads your message at its next step"),
    );
  });
});

describe("af resume with piped input", () => {
  beforeEach(() => {
    vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from([]) as typeof process.stdin);
  });

  it("is a usage error without an id when there is no terminal", async () => {
    await expect(run("resume")).rejects.toBeInstanceOf(UsageError);
    expect(fake.listTasks).not.toHaveBeenCalled();
  });

  it("prints the pending question and exits without opening a prompt", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const waiting = makeTask({ status: "awaiting_input", pendingInput: escalation });
    fake.getTask.mockResolvedValueOnce(waiting);
    await run("resume", waiting.id);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("af reply aaaaaaaa"));
    expect(fake.reply).not.toHaveBeenCalled();
  });
});
