import { PassThrough } from "node:stream";
import { plainStyle } from "@af/client";
import { afterEach, expect, it, vi } from "vitest";
import { createPromptIo } from "../src/prompt";
import { createTerminal } from "../src/terminal";
import { terminal } from "./terminal";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("preserves a partial command across live output and completes its argument before submitting", async () => {
  const tty = terminal();
  const io = createPromptIo(plainStyle);
  try {
    const lines = io.lines[Symbol.asyncIterator]();
    io.prompt("af > ");
    await tty.type("/op");
    expect(tty.screen()).toContain("/open");
    io.write("task completed");
    expect(tty.screen()).toContain("task completed");
    await tty.type("\r3\r");
    expect(await lines.next()).toMatchObject({ value: "/open 3" });
    await tty.type("/rep\t\r");
    expect(await lines.next()).toMatchObject({ value: "/repos" });
  } finally {
    io.close();
  }
});

it("picks a command from the menu with the arrows, and keeps it closed for recalled lines", async () => {
  const [up, down] = ["\x1b[A", "\x1b[B"];
  const tty = terminal();
  const io = createPromptIo(plainStyle);
  try {
    const lines = io.lines[Symbol.asyncIterator]();
    io.prompt("af > ");
    await tty.type("/");
    expect(tty.screen()).toContain("› /new [text]");
    await tty.type(down);
    expect(tty.screen()).toContain("› /tasks");
    await tty.type("\r");
    expect(await lines.next()).toMatchObject({ value: "/tasks" });
    // Up from the first one goes to the last.
    await tty.type("/" + up + "\r");
    expect(await lines.next()).toMatchObject({ value: "/exit" });
    await tty.type("/repos\r");
    expect(await lines.next()).toMatchObject({ value: "/repos" });

    const before = tty.screen().length;
    await tty.type(up + up);
    await tty.type("\r");
    expect(tty.screen().slice(before)).not.toContain("›");
    expect(await lines.next()).toMatchObject({ value: "/exit" });
  } finally {
    io.close();
  }
  io.write("The task carries on.");
  expect(tty.screen()).toMatch(/The task carries on\.\n$/);
});

it("discards typed text on Ctrl-C, then waits for two interrupts at an empty prompt to quit", async () => {
  const tty = terminal();
  const io = createPromptIo(plainStyle);
  try {
    const lines = io.lines[Symbol.asyncIterator]();
    // Left arrow puts the cursor before the final 'd' when Ctrl-C arrives.
    await tty.type("discard\x1b[D\x03keep\r");
    expect(await lines.next()).toMatchObject({ value: "keep" });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    await tty.type("\x03");
    // One that comes much later starts over.
    vi.advanceTimersByTime(2000);
    await tty.type("\x03");
    expect(tty.screen().match(/Press Ctrl-C again/g)).toHaveLength(2);
    await tty.type("\x03");
    expect((await lines.next()).done).toBe(true);
  } finally {
    io.close();
  }
});

it("is interactive only when both ends are a terminal", () => {
  terminal();
  expect(createTerminal({ time: false }).interactive).toBe(true);
  vi.spyOn(process, "stdin", "get").mockReturnValue(
    new PassThrough() as unknown as typeof process.stdin,
  );
  expect(createTerminal({ time: false }).interactive).toBe(false);
});
