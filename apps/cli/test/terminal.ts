import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { vi } from "vitest";

/**
 * A terminal to type into, in place of the real one. Node's own readline processes the
 * keystrokes. `vi.restoreAllMocks` and `vi.unstubAllEnvs` put everything back.
 */
export function terminal() {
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
    /** Everything written so far, control characters included. */
    screen: () => screen,
    async type(text: string) {
      stdin.write(text);
      await setImmediate();
    },
  };
}
