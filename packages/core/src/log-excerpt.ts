import { stripVTControlCharacters } from "node:util";
import { sensitive } from "./file-safety";

const command =
  /^\$ (?:pnpm|npm|yarn|node|bun|npx|vitest|jest|pytest|python3?|go|cargo|make|mvn|gradle|dotnet)\b[\w ./@:-]*$/;
const failure =
  /(?:^|\s)(?:(?:[\w.]+Error|Error|Assertion|Expected|Received|actual|error TS\d+)\s*[:(]|FAIL(?:ED)?\b|panic:|fatal:|cannot find module|command not found|out of memory|timed out|timeout|connection refused|ECONN\w+|exit (?:code|status) [1-9]|\d+ failed\b)/i;
/** `src/api/orders.test.ts`, whose length alone would look like a key. */
const file = /(?:[\w.@-]+\/)+[\w.-]+\.[a-z]{1,5}\b/g;

/** Text from a pipeline that could hold something private, and is then left out whole. */
export const unsafeLogText = (value: string) =>
  sensitive.test(value) ||
  /[\p{Cc}\p{Cf}]|(?:password|passwd|secret|token|credentials?|api[ _-]?key|private[ _-]?key|authorization|bearer|basic\s|cookie|access[ _-]?key|\/\/|gl[a-z]+-|xox[baprs]-|[\w+/-]{32,})/iu.test(
    value,
  );

export interface LogLine {
  number: number;
  text: string;
}

/**
 * The lines of a job's log that say why it failed, and the command before them. Whatever is
 * not recognized as a failure, or could hold something private, is dropped. `tail` also keeps
 * the last lines as they are: formatters and linters explain themselves without such words.
 */
export function logExcerpt(
  text: string,
  { hide, files = false, tail = 0 }: { hide?: string; files?: boolean; tail?: number } = {},
): LogLine[] {
  if (text.includes("\0") || /-----BEGIN [^\n]*PRIVATE KEY-----/.test(text)) return [];
  const lines: LogLine[] = [];
  const last: LogLine[] = [];
  let lastCommand: LogLine | undefined;
  for (const [index, raw] of text.split("\n").entries()) {
    if (raw.length > 1024) continue;
    const clean = stripVTControlCharacters(raw).trim();
    if (
      clean.length > 256 ||
      sensitive.test(clean) ||
      unsafeLogText(files ? clean.replace(file, "file") : clean) ||
      (hide && clean.includes(hide))
    )
      continue;
    const line = { number: index + 1, text: clean };
    if (tail && clean) {
      last.push(line);
      if (last.length > tail) last.shift();
    }
    if (command.test(clean)) lastCommand = line;
    else if (failure.test(clean)) {
      lines.push(line);
      if (lines.length > 11) lines.shift();
    }
  }
  if (lines.length && lastCommand && lastCommand.number < lines[0]!.number)
    lines.unshift(lastCommand);
  if (!last.length) return lines;
  return [...lines.filter((line) => line.number < last[0]!.number), ...last];
}
