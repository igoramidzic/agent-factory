/** A process that this app starts, such as the job of the index, and what it writes. */

import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseEnv } from "node:util";
import { findUp } from "@af/core";
import { z } from "zod";
import type { Settings } from "./settings";

export type Env = Record<string, string | undefined>;

export interface ProcessLine {
  /** Counts from 1. */
  number: number;
  at: Date;
  severity: "INFO" | "WARNING" | "ERROR";
  message: string;
  /** What the process wrote with it, such as a repository and the reason. */
  fields: Record<string, unknown>;
}

export interface ProcessView {
  state: "idle" | "running" | "stopping" | "ended";
  startedAt: Date | null;
  endedAt: Date | null;
  /** 0: everything was done. Null: it has not ended, or a signal ended it. */
  exitCode: number | null;
  /** Whether somebody asked it to end here. */
  stopped: boolean;
  lines: ProcessLine[];
}

export interface ProcessOptions {
  /** The environment without what `.env` adds, so that each start reads that file afresh. */
  env: Env;
  command?: string[];
  cwd?: string;
}

/** The source of another app, started as its own script does it. */
export const sourceOf = (file: string) => [
  process.execPath,
  // Node.js says at each start that its support for proxies is new. In the log it looks like an error.
  "--disable-warning=UNDICI-EHPA",
  "--import",
  "tsx",
  file,
];

const LINES = 2000;
/** It puts away what it holds and says that it was stopped. Then there is no more to wait for. */
const STOP_MS = 30_000;

export class Process {
  /** Until the one that was started last is over. */
  ended: Promise<void> = Promise.resolve();
  private child: ChildProcess | undefined;
  private view: Omit<ProcessView, "lines"> = {
    state: "idle",
    startedAt: null,
    endedAt: null,
    exitCode: null,
    stopped: false,
  };
  private lines: ProcessLine[] = [];
  private count = 0;

  constructor(
    /** Settings that it always gets, whatever `.env` says. It has to write where this app reads. */
    private readonly given: Env,
    private readonly options: Required<ProcessOptions>,
  ) {}

  get running(): boolean {
    return !!this.child;
  }

  /** What it will find when it reads `.env` itself. One without a value is as good as none. */
  settings(): Env {
    const file = findUp(".env", this.options.cwd);
    const written = file ? parseEnv(readFileSync(file, "utf8")) : {};
    const all = { ...written, ...this.options.env, ...this.given };
    return Object.fromEntries(Object.entries(all).filter(([, value]) => value));
  }

  /** Its state, and what it wrote after this line. */
  look(after = 0): ProcessView {
    return { ...this.view, lines: this.lines.filter(({ number }) => number > after) };
  }

  /** `more`: settings of this start alone. */
  start(more: Env = {}): void {
    if (this.child) throw new Error("It is still running.");
    const { command, cwd, env } = this.options;
    const [program, ...args] = command;
    const hide = secretsOf(this.settings());
    this.lines = [];
    this.count = 0;
    this.view = {
      state: "running",
      startedAt: new Date(),
      endedAt: null,
      exitCode: null,
      stopped: false,
    };
    const child = spawn(program!, args, {
      cwd,
      env: { ...env, ...this.given, ...more },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    for (const [stream, severity] of [
      [child.stdout, "INFO"],
      [child.stderr, "ERROR"],
    ] as const)
      createInterface({ input: stream }).on("line", (line) => this.write(hide(line), severity));
    this.ended = new Promise((resolve) => {
      const end = (exitCode: number | null) => {
        this.child = undefined;
        this.view = { ...this.view, state: "ended", endedAt: new Date(), exitCode };
        resolve();
      };
      child.once("error", (error) => {
        this.write(`It could not be started: ${hide(error.message)}`, "ERROR");
        end(null);
      });
      child.once("close", (exitCode) => {
        if (this.child === child) end(exitCode);
      });
    });
  }

  /** Asks it to end, and waits until it has. */
  async stop(): Promise<void> {
    const { child } = this;
    if (!child) return;
    this.view = { ...this.view, state: "stopping", stopped: true };
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    await this.ended;
    clearTimeout(timer);
  }

  private write(line: string, severity: ProcessLine["severity"]) {
    if (!line.trim()) return;
    this.lines.push({ number: ++this.count, at: new Date(), ...entryOf(line, severity) });
    if (this.lines.length > LINES) this.lines.shift();
  }
}

/** Where this app reads, for a process that writes there. */
export const databaseEnv = (settings: Settings): Env => ({
  DATABASE_URL: settings.DATABASE_URL,
  AF_DB_AUTH: settings.AF_DB_AUTH,
  AF_DB_HOST: settings.AF_DB_HOST ?? "",
  AF_DB_USER: settings.AF_DB_USER ?? "",
  AF_DB_NAME: settings.AF_DB_NAME ?? "",
});

const entrySchema = z.looseObject({
  severity: z.enum(["INFO", "WARNING", "ERROR"]),
  message: z.string(),
});

/** Our processes write JSON. What Node.js says when one cannot start is plain text. */
function entryOf(
  line: string,
  severity: ProcessLine["severity"],
): Omit<ProcessLine, "number" | "at"> {
  try {
    const { severity, message, ...fields } = entrySchema.parse(JSON.parse(line));
    return { severity, message, fields };
  } catch {
    return { severity, message: line, fields: {} };
  }
}

/** Takes the secrets of the environment out of a text, should an error ever have one in it. */
export function secretsOf(env: Env): (text: string) => string {
  const secrets = Object.entries(env)
    .flatMap(([name, value = ""]) => [
      /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|DATABASE_URL/i.test(name) ? value : "",
      // Any address can have a password in it, such as that of a proxy.
      URL.canParse(value) ? new URL(value).password : "",
    ])
    .filter((secret) => secret.length >= 8);
  return (text) => secrets.reduce((clean, secret) => clean.replaceAll(secret, "[hidden]"), text);
}
