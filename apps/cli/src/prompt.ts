/**
 * A prompt that stays open while output arrives: each printed line is written
 * above the prompt, and the prompt is redrawn with whatever the user had typed.
 */
import { clearLine, createInterface, cursorTo } from "node:readline";
import { PROMPT, type SessionIo } from "./session";

/** How long a first Ctrl-C at an empty prompt waits for a second one. */
const LEAVE_WINDOW_MS = 2_000;

export function createPromptIo(dim: (text: string) => string): SessionIo {
  const output = process.stdout;
  const rl = createInterface({
    input: process.stdin,
    output,
    terminal: true,
    historySize: 200,
    prompt: PROMPT,
  });
  let open = true;
  let leaving = false;
  rl.on("close", () => {
    open = false;
  });

  const write = (text: string) => {
    if (!open) {
      output.write(`${text}\n`);
      return;
    }
    clearLine(output, 0);
    cursorTo(output, 0);
    output.write(`${text}\n`);
    rl.prompt(true);
  };

  // Ctrl-C clears what was typed; at an empty prompt, twice in a row leaves.
  // Tasks run on the server, so leaving never stops one.
  rl.on("SIGINT", () => {
    if (rl.line.length > 0) {
      rl.write(null, { ctrl: true, name: "u" });
      return;
    }
    if (leaving) {
      output.write("\n");
      rl.close();
      return;
    }
    leaving = true;
    write(dim("Press Ctrl-C again (or Ctrl-D) to leave. Tasks keep running on the server."));
    setTimeout(() => {
      leaving = false;
    }, LEAVE_WINDOW_MS).unref();
  });

  return {
    write,
    prompt(text) {
      if (!open) return;
      rl.setPrompt(text);
      rl.prompt();
    },
    lines: rl,
    close() {
      if (open) rl.close();
    },
  };
}
