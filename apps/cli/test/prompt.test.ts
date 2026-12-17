import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { plainStyle } from "@af/client";
import { afterEach, expect, it, vi } from "vitest";
import { createPromptIo } from "../src/prompt";
import { createTerminal } from "../src/terminal";

// Let Node's own readline process the keystrokes, without touching the real TTY.
function terminal() {
  // Node disables line editing (Ctrl-U, cursor movement) on dumb terminals.
  vi.stubEnv("TERM", "xterm-256color");
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
  const stdout = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
  let screen = "";
  stdout.on("data", (chunk: Buffer) => {
    screen += chunk.toString();
  });
  vi.spyOn(process, "stdin", "get").mockReturnValue(stdin as unknown as typeof process.stdin);
  vi.spyOn(process, "stdout", "get").mockReturnValue(stdout as unknown as typeof process.stdout);
  return {
    screen: () => screen,
    async type(text: string) {
      stdin.write(text);
      await setImmediate();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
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

it("discards typed text on Ctrl-C, then waits for two interrupts at an empty prompt to quit", async () => {
  const tty = terminal();
  const io = createPromptIo(plainStyle);
  try {
    const lines = io.lines[Symbol.asyncIterator]();
    // Left arrow puts the cursor before the final 'd' when Ctrl-C arrives.
    await tty.type("discard\x1b[D\x03keep\r");
    expect(await lines.next()).toMatchObject({ value: "keep" });
    await tty.type("\x03");
    expect(tty.screen()).toContain("Press Ctrl-C again");
    await tty.type("\x03");
    expect((await lines.next()).done).toBe(true);
  } finally {
    io.close();
  }
});

it("returns an answer or detaches when a user interrupts a one-off question", async () => {
  const tty = terminal();
  const term = createTerminal({ time: false });
  expect(term.interactive).toBe(true);
  const answer = term.ask("Choose: ");
  await tty.type("2\r");
  expect(await answer).toBe("2");
  const cancelled = term.ask("Choose again: ");
  await tty.type("\x03");
  expect(await cancelled).toBeNull();
});
