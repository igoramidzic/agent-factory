/** Starts the app again when the code of its server changes, while it is developed. */

import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";

/** What is sent to the app. It ends when nothing that it started is at work. */
const CHANGED = "changed";
/** Editors and Git write several files at a time. */
const SETTLE_MS = 200;
const LOOK_MS = 1000;

export interface Fresh {
  /** Asks the app to end, and does not start it again. */
  stop(signal: NodeJS.Signals): void;
  /** The exit code of the app, once it has ended for good. */
  ended: Promise<number>;
}

/** Runs the command, and once more whenever something in these files and folders changes. */
export function keepFresh(
  command: string[],
  places: string[],
  say: (text: string) => void = (text) => void process.stdout.write(text),
): Fresh {
  const [program, ...args] = command;
  let child: ChildProcess | undefined;
  let changed = false;
  /** The files as they were when somebody last heard of a change. */
  let seen = stateOf(places);
  let stopping = false;
  let first = true;
  let settling: NodeJS.Timeout | undefined;
  let finish!: (code: number) => void;
  const ended = new Promise<number>((resolve) => (finish = resolve));

  const start = () => {
    changed = false;
    child = spawn(program!, args, { stdio: ["inherit", "inherit", "inherit", "ipc"] });
    // It may end just as something is sent to it.
    child.on("error", () => undefined);
    child.once("close", (code) => {
      child = undefined;
      if (stopping || (!changed && (first || code === 0))) end(code ?? 1);
      else {
        first = false;
        if (changed) start();
        else say("The admin app ended. It starts again with the next change.\n");
      }
    });
  };
  const watchers = places.map((place) =>
    watch(place, { recursive: true }, () => {
      clearTimeout(settling);
      settling = setTimeout(() => {
        const now = stateOf(places);
        if (now === seen) return;
        seen = now;
        if (!child) return start();
        changed = true;
        if (child.connected) child.send(CHANGED);
      }, SETTLE_MS);
    }),
  );
  const end = (code: number) => {
    clearTimeout(settling);
    for (const watcher of watchers) watcher.close();
    finish(code);
  };

  start();
  return {
    ended,
    stop(signal) {
      stopping = true;
      clearTimeout(settling);
      if (child) child.kill(signal);
      else end(0);
    },
  };
}

/** Tells one state of the files from another. macOS reports a change more than once, even late. */
function stateOf(places: string[]): string {
  const files = places.flatMap((place) =>
    statSync(place, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(place, { recursive: true, encoding: "utf8" }).map((name) => join(place, name))
      : [place],
  );
  return files
    .map((file) => `${file} ${statSync(file, { throwIfNoEntry: false })?.mtimeMs}`)
    .sort()
    .join("\n");
}

/**
 * The side of the app: ends it after a change, but not while something that it started is at work,
 * since that may take hours and would end with it.
 */
export function endWhenChanged(
  busy: () => boolean,
  end: () => void,
  say: (text: string) => void = (text) => void process.stdout.write(text),
): void {
  let waiting: NodeJS.Timeout | undefined;
  process.on("message", (message) => {
    if (message !== CHANGED || waiting) return;
    if (busy())
      say("The server's code changed. It starts again when what it runs now has ended.\n");
    const look = () => {
      if (busy()) return;
      clearInterval(waiting);
      say("The server's code changed. Starting again.\n");
      end();
    };
    waiting = setInterval(look, LOOK_MS);
    look();
  });
  // Nobody would be left to stop it.
  process.once("disconnect", end);
}
