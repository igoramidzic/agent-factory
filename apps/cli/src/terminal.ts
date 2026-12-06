import { createInterface } from "node:readline";
import { colorStyle, plainStyle } from "@af/client";
import type { Terminal } from "./watch";

export function createTerminal(options: { time: boolean; verbose?: boolean }): Terminal {
  const color = Boolean(process.stdout.isTTY) && !process.env["NO_COLOR"];
  return {
    ctx: {
      style: color ? colorStyle : plainStyle,
      width: Math.min(process.stdout.columns || 100, 140),
      time: options.time,
      verbose: options.verbose ?? false,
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
