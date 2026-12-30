/** A container CLI for tests: it keeps every call, and a script says how each one ends. */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildLike, SpawnFn } from "./process";

export interface Call {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stdin: Buffer[];
}

/** Stands in for a process. Nothing starts, and the test says what it does. */
export class FakeChild extends EventEmitter implements ChildLike {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed: NodeJS.Signals[] = [];
  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.killed.push(signal);
    this.finish(137);
    return true;
  }
  finish(code: number, out = "", err = ""): void {
    if (out) this.stdout.write(out);
    if (err) this.stderr.write(err);
    setImmediate(() => this.emit("close", code));
  }
}

/** `script` decides how each spawned process behaves; default is a clean empty exit. */
export function harness(
  initial: (call: Call, child: FakeChild) => void = (_c, child) => child.finish(0),
) {
  let script = initial;
  const calls: Call[] = [];
  const children: FakeChild[] = [];
  const spawn: SpawnFn = (command, args, env) => {
    const child = new FakeChild();
    const call: Call = { command, args: [...args], env, stdin: [] };
    child.stdin.on("data", (chunk: Buffer) => call.stdin.push(chunk));
    calls.push(call);
    children.push(child);
    // Let the caller attach listeners and write stdin before the script responds.
    setImmediate(() => script(call, child));
    return child;
  };
  return {
    spawn,
    calls,
    children,
    setScript(next: typeof initial) {
      script = next;
    },
  };
}
