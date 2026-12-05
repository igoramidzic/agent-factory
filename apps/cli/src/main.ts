import { CommanderError } from "commander";
import { buildProgram, exitCodeFor } from "./program";

async function main(): Promise<void> {
  try {
    await buildProgram().parseAsync(process.argv);
  } catch (error) {
    if (error instanceof CommanderError) {
      // Help and version are successes; everything else commander rejects is bad usage.
      process.exitCode = error.exitCode === 0 ? 0 : 2;
      return;
    }
    const { code, message } = exitCodeFor(error);
    process.stderr.write(`af: ${message.split("\n")[0] ?? message}\n`);
    process.exitCode = code;
  }
}

void main();
