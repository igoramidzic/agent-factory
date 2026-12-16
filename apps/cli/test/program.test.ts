import type * as AfClient from "@af/client";
import type { AgentFactoryClient } from "@af/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UsageError } from "../src/errors";
import { makeTask } from "./fixtures";

const fake = {
  createTask: vi.fn(() => Promise.resolve(makeTask({ status: "queued" }))),
  sendMessage: vi.fn(() => Promise.resolve(makeTask({ status: "queued" }))),
  listEvents: vi.fn(() => Promise.resolve({ events: [] })),
  getTask: vi.fn(() => Promise.resolve(makeTask())),
  listTasks: vi.fn(() => Promise.resolve({ tasks: [] })),
};

vi.mock("@af/client", async (importOriginal) => ({
  ...(await importOriginal<typeof AfClient>()),
  resolveConnection: () => Promise.resolve({ baseUrl: "http://x", token: "t" }),
  createClient: () => fake as unknown as AgentFactoryClient,
}));

const { buildProgram } = await import("../src/program");

const run = (...args: string[]) => buildProgram().parseAsync(["node", "af", ...args]);

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("af submit --pr", () => {
  it("requires a repository even when the prompt names one", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(run("submit", "Fix PAY/ledger", "--no-watch")).rejects.toThrow(/--repo/);
    expect(fake.createTask).not.toHaveBeenCalled();
  });

  it("parses the pull request number and passes it on the request", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await run("submit", "fix", "the", "bug", "--repo", "PAY/ledger", "--pr", "42", "--no-watch");
    expect(fake.createTask).toHaveBeenCalledWith({
      prompt: "fix the bug",
      repo: "PAY/ledger",
      pr: 42,
    });
  });

  it("rejects a non-positive or non-numeric --pr", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(
      run("submit", "x", "--repo", "PAY/ledger", "--pr", "0", "--no-watch"),
    ).rejects.toThrow();
    await expect(
      run("submit", "x", "--repo", "PAY/ledger", "--pr", "abc", "--no-watch"),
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

describe("af resume", () => {
  it("is a usage error without an id when there is no terminal", async () => {
    const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    try {
      await expect(run("resume")).rejects.toBeInstanceOf(UsageError);
      expect(fake.listTasks).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(process.stdin, "isTTY", original);
      else Reflect.deleteProperty(process.stdin, "isTTY");
    }
  });
});
