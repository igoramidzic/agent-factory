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
  };
}
