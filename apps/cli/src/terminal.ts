import { createInterface } from "node:readline";
import { createInterface as createPromptInterface } from "node:readline/promises";
import { colorStyle, plainStyle } from "@af/client";
import type { Terminal } from "./watch";

export function createTerminal(options: { time: boolean }): Terminal {
  const color = Boolean(process.stdout.isTTY) && !process.env["NO_COLOR"];
  return {
    ctx: {
      style: color ? colorStyle : plainStyle,
      width: Math.min(process.stdout.columns || 100, 140),
      time: options.time,
    },
    interactive: Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY),
    out: (line) => console.log(line),
    ask: (prompt) =>
      new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        rl.on("SIGINT", () => {
          rl.close();
          resolve(null);
        });
        // EOF (Ctrl-D) closes the interface without an answer.
        rl.on("close", () => resolve(null));
        rl.question(prompt, (answer) => {
          resolve(answer);
          rl.close();
        });
      }),
  };
}

/**
 * Reads one line with node:readline/promises. A fresh interface per prompt keeps stdin
 * paused while a task runs, so Ctrl-C then reaches the process SIGINT handler.
 * Resolves null on EOF (Ctrl-D) and on Ctrl-C at the prompt.
 */
export async function readLine(prompt: string): Promise<string | null> {
  const rl = createPromptInterface({ input: process.stdin, output: process.stdout });
  const closed = new Promise<null>((resolve) => {
    rl.once("close", () => resolve(null));
    rl.once("SIGINT", () => rl.close());
  });
  try {
    return await Promise.race([rl.question(prompt).catch(() => null), closed]);
  } finally {
    rl.close();
  }
}
