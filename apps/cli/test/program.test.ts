import { Readable } from "node:stream";
import type * as AfClient from "@af/client";
import type { AgentFactoryClient } from "@af/client";
import { ev, makeTask } from "@af/client/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsageError } from "../src/errors";
import { terminal } from "./terminal";

const fake = {
  createTask: vi.fn(() => Promise.resolve(makeTask({ status: "queued" }))),
  sendMessage: vi.fn(() => Promise.resolve(makeTask({ status: "queued" }))),
  listEvents: vi.fn<AgentFactoryClient["listEvents"]>(async () => ({ events: [] })),
  getTask: vi.fn(() => Promise.resolve(makeTask())),
  listTasks: vi.fn<AgentFactoryClient["listTasks"]>(async () => ({ tasks: [] })),
  deleteTask: vi.fn<AgentFactoryClient["deleteTask"]>(async () => undefined),
  cancel: vi.fn(() => Promise.resolve(makeTask({ status: "cancelled" }))),
  catalog: vi.fn(async () => ({
    tlas: [
      {
        key: "PAY",
        name: "Payments",
        description: "Money in and out",
        repos: [{ name: "ledger", description: "Books every entry", aliases: ["books"] }],
      },
    ],
  })),
};

vi.mock("@af/client", async (importOriginal) => ({
  ...(await importOriginal<typeof AfClient>()),
  resolveConnection: () => Promise.resolve({ baseUrl: "http://x", token: "t" }),
  createClient: () => fake as unknown as AgentFactoryClient,
}));

const { buildProgram } = await import("../src/program");

const run = (...args: string[]) => buildProgram().parseAsync(["node", "af", ...args]);

/** Whatever the commands print, a line each. */
function printed() {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  return () => log.mock.calls.map(([line]) => String(line));
}

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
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

  it("deletes what a list of statuses selects, and says when that is nothing", async () => {
    const lines = printed();
    const failed = makeTask({ status: "failed", title: "Old task" });
    fake.listTasks.mockResolvedValueOnce({ tasks: [failed] });
    await run("rm", "--status", "failed, cancelled", "--yes");
    expect(fake.listTasks).toHaveBeenCalledWith({ limit: 200, status: "failed,cancelled" });
    expect(fake.deleteTask).toHaveBeenCalledExactlyOnceWith(failed.id);
    await run("rm", "--status", "failed", "--yes");
    expect(lines()).toEqual(["Deleted aaaaaaaa  Old task", "No tasks match."]);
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

  it("prints tasks and repositories for a person to read", async () => {
    const lines = printed();
    const finished = makeTask({ status: "completed", title: "Add retries", turns: 2 });
    fake.listTasks.mockResolvedValueOnce({ tasks: [finished] });
    await run("ls");
    expect(fake.listTasks).toHaveBeenCalledWith({ status: undefined, limit: 20 });
    expect(lines()).toEqual([expect.stringMatching(/^aaaaaaaa {2}completed .* Add retries \(2 t/)]);

    fake.getTask.mockResolvedValueOnce(finished);
    await run("status", finished.id);
    expect(lines()).toContain("status:   completed");
    expect(lines().at(-1)).toContain('af send aaaaaaaa "<message>"');

    await run("repos");
    expect(lines().slice(-2)).toEqual([
      "PAY  Payments - Money in and out",
      "  ledger (aka books) - Books every entry",
    ]);
    await run("cancel", finished.id, finished.id);
    expect(fake.cancel).toHaveBeenCalledTimes(2);
    expect(lines().at(-1)).toBe("Task aaaaaaaa is now cancelled.");
  });

  it.each(["0", "201", "2.5", "many"])("refuses a limit of %s", async (limit) => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(run("ls", "--limit", limit)).rejects.toThrow("an integer from 1 to 200");
    expect(fake.listTasks).not.toHaveBeenCalled();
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

  it("follows the chat to its end, and at a terminal keeps it open for more", async () => {
    const lines = printed();
    fake.getTask.mockResolvedValue(makeTask({ status: "completed" }));
    fake.listEvents.mockImplementation(async (_, { after = 0 } = {}) => ({
      events: after ? [] : [ev(1, "task.completed", { summary: "Retries added." })],
    }));
    const submit = () => run("submit", "Add retries", "--repo", "PAY/ledger");
    await submit();
    expect(lines()[0]).toBe("Task " + makeTask().id);
    expect(lines()).toContainEqual(expect.stringMatching(/^ +\| Retries added\.$/));
    expect(lines()).toContain("Task completed.");

    const tty = terminal();
    const chat = submit();
    await vi.waitFor(() => expect(tty.screen()).toContain("Type a follow-up to continue"));
    expect(tty.screen()).toContain("Retries added.");
    await tty.type("/exit\r");
    await chat;
    expect(tty.screen()).toContain("af resume aaaaaaaa");
    expect(fake.createTask).toHaveBeenCalledTimes(2);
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

  it("reaches a chat that was given repositories after it started", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const chat = { scopeVersion: 2, execute: true, edit: true, images: false };
    fake.getTask.mockResolvedValueOnce(makeTask({ status: "completed", chat }));
    await run("send", "aaaaaaaa-1111-4111-8111-111111111111", "go", "on", "--no-watch");
    expect(fake.sendMessage).toHaveBeenLastCalledWith(expect.any(String), {
      text: "go on",
      scopeVersion: 2,
    });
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

  it("replays the end of the history and exits without opening a prompt", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const old = makeTask({ status: "cancelled", historyOnly: true });
    fake.getTask.mockResolvedValue(old);
    await run("resume", old.id);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("from before chats"));
  });
});
