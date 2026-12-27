/** The job that reads the repositories, in a process of its own as `pnpm codebase-index` runs it. */

import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import {
  covered,
  envSchema,
  findUp,
  GITHUB_SCOPE,
  GITLAB_SCOPE,
  scopes,
  type Scopes,
} from "@af/core";
import { ANALYSIS_VERSION, type Provider } from "@af/codebase-index";
import { z } from "zod";
import { Refused } from "../http";
import type { Settings } from "../settings";

type Env = Record<string, string | undefined>;

const folder = fileURLToPath(new URL("../../../../codebase-index", import.meta.url));
const COMMAND = [
  process.execPath,
  // Node.js says at each start that its support for proxies is new. In the log it looks like an error.
  "--disable-warning=UNDICI-EHPA",
  ...["--import", "tsx", "src/main.ts"],
];

/** The settings of the job that say what a run does. The job itself reads them once more. */
const schema = envSchema.pick({ AF_SCM_GITLAB_URL: true }).extend({
  AF_CODEBASE_INDEX_GITLAB: scopes(GITLAB_SCOPE),
  AF_CODEBASE_INDEX_GITLAB_TOKEN: z.string().optional(),
  AF_CODEBASE_INDEX_GITHUB: scopes(GITHUB_SCOPE),
  AF_CODEBASE_INDEX_MODEL: z.string().optional(),
  AF_CODEBASE_INDEX_MAX: z.coerce.number().int().min(1).max(32).default(4),
});

/** A repository that the index has read, and with which version of the analysis. */
export interface Indexed {
  provider: Provider;
  slug: string;
  version: number;
}

/** What a run would do with the settings as they are now. */
export interface JobPlan {
  /**
   * Why it cannot start. `nothing`: the settings name no repository. `token`: they name GitLab
   * groups without a token. `invalid`: one of them cannot be read, and `said` tells which.
   */
  problem: "nothing" | "token" | "invalid" | null;
  said: string | null;
  gitlab: Scopes & { url: string };
  github: Scopes;
  /** Sums up what it reads. Null: no model is called. */
  model: string | null;
  atOnce: number;
  /**
   * Repositories of the index that the settings name, and those of them that an older version of
   * the analysis read. The run reads these again, whether they changed or not.
   */
  kept: { count: number; older: number };
  /** Repositories of the index that the settings no longer name. The run removes them. */
  dropped: { count: number; first: string[] };
}

export interface JobLine {
  /** Counts from 1. */
  number: number;
  at: Date;
  severity: "INFO" | "WARNING" | "ERROR";
  message: string;
  /** What the job wrote with it, such as the repository and the reason. */
  fields: Record<string, unknown>;
}

/** The run that this app started last. */
export interface JobView {
  state: "idle" | "running" | "stopping" | "ended";
  startedAt: Date | null;
  endedAt: Date | null;
  /** 0: everything was done. Null: it has not ended, or a signal ended it. */
  exitCode: number | null;
  /** Whether somebody asked it to end here. */
  stopped: boolean;
  /** Its row in the index, once that was seen. */
  run: string | null;
  lines: JobLine[];
}

const LINES = 2000;
const DROPPED = 5;
/** The job puts away what it holds and says that it was stopped. Then there is no more to wait for. */
const STOP_MS = 30_000;

export class Job {
  private process: ChildProcess | undefined;
  private ended: Promise<void> = Promise.resolve();
  private view: Omit<JobView, "lines"> = {
    state: "idle",
    startedAt: null,
    endedAt: null,
    exitCode: null,
    stopped: false,
    run: null,
  };
  private lines: JobLine[] = [];
  private count = 0;

  constructor(
    private readonly settings: Settings,
    private readonly options: {
      /** The environment without what `.env` adds, so that a run reads that file afresh. */
      env: Env;
      command?: string[];
      cwd?: string;
    },
  ) {}

  /** The environment of a run. It always writes where this app reads. */
  private env(): Env {
    const { settings } = this;
    return {
      ...this.options.env,
      DATABASE_URL: settings.DATABASE_URL,
      AF_DB_AUTH: settings.AF_DB_AUTH,
      AF_DB_HOST: settings.AF_DB_HOST ?? "",
      AF_DB_USER: settings.AF_DB_USER ?? "",
      AF_DB_NAME: settings.AF_DB_NAME ?? "",
      AF_CODEBASE_INDEX_DB_SCHEMA: settings.AF_CODEBASE_INDEX_DB_SCHEMA,
    };
  }

  /** What the job will find when it reads `.env` itself. */
  private read(): Env {
    const file = findUp(".env", this.options.cwd ?? folder);
    return { ...(file ? parseEnv(readFileSync(file, "utf8")) : {}), ...this.env() };
  }

  plan(indexed: Indexed[]): JobPlan {
    const given = Object.entries(this.read()).filter(([, value]) => value);
    const parsed = schema.safeParse(Object.fromEntries(given));
    const settings = parsed.data ?? schema.parse({});
    const gitlab = settings.AF_CODEBASE_INDEX_GITLAB;
    const github = settings.AF_CODEBASE_INDEX_GITHUB;
    const named = ({ provider, slug }: Indexed) =>
      covered(provider === "github" ? github : gitlab, slug);
    const kept = indexed.filter(named);
    const dropped = indexed.filter((repository) => !named(repository));
    const problem = parsed.error
      ? "invalid"
      : !gitlab.names.length && !github.names.length
        ? "nothing"
        : gitlab.names.length && !settings.AF_CODEBASE_INDEX_GITLAB_TOKEN
          ? "token"
          : null;
    return {
      problem,
      said:
        parsed.error?.issues
          .map(({ path, message }) => `${path.join(".")}: ${message}`)
          .join(" ") ?? null,
      gitlab: { ...gitlab, url: settings.AF_SCM_GITLAB_URL },
      github,
      model: settings.AF_CODEBASE_INDEX_MODEL ?? null,
      atOnce: settings.AF_CODEBASE_INDEX_MAX,
      kept: {
        count: kept.length,
        older: kept.filter(({ version }) => version < ANALYSIS_VERSION).length,
      },
      dropped: {
        count: problem ? 0 : dropped.length,
        first: problem ? [] : dropped.slice(0, DROPPED).map(({ slug }) => slug),
      },
    };
  }

  /** The state of the run, and what it wrote after this line. */
  look(after = 0): JobView {
    return { ...this.view, lines: this.lines.filter(({ number }) => number > after) };
  }

  /**
   * Hears which run the index says is in progress, and tells whether that is so. None was when this
   * app started its own, so the first one from then on is that. It is over with its process, even
   * if that had no time to write it down.
   */
  goesOn(run: string): boolean {
    if (this.process) this.view.run ??= run;
    return !!this.process || run !== this.view.run;
  }

  start(): void {
    if (this.process) throw new Refused("A run that this app started is still in progress.");
    const [command, ...args] = this.options.command ?? COMMAND;
    const hide = secretsOf(this.read());
    this.lines = [];
    this.count = 0;
    this.view = {
      ...{ state: "running", startedAt: new Date(), endedAt: null },
      ...{ exitCode: null, stopped: false, run: null },
    };
    const child = spawn(command!, args, {
      cwd: this.options.cwd ?? folder,
      env: this.env(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.process = child;
    for (const [stream, severity] of [
      [child.stdout, "INFO"],
      [child.stderr, "ERROR"],
    ] as const)
      createInterface({ input: stream }).on("line", (line) => this.write(hide(line), severity));
    this.ended = new Promise((resolve) => {
      const end = (exitCode: number | null) => {
        this.process = undefined;
        this.view = { ...this.view, state: "ended", endedAt: new Date(), exitCode };
        resolve();
      };
      child.once("error", (error) => {
        this.write(`The job could not be started: ${hide(error.message)}`, "ERROR");
        end(null);
      });
      child.once("close", (exitCode) => {
        if (this.process === child) end(exitCode);
      });
    });
  }

  /** Asks the run to end, and waits until it has. */
  async stop(): Promise<void> {
    const { process: child } = this;
    if (!child) return;
    this.view = { ...this.view, state: "stopping", stopped: true };
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    await this.ended;
    clearTimeout(timer);
  }

  private write(line: string, severity: JobLine["severity"]) {
    if (!line.trim()) return;
    this.lines.push({ number: ++this.count, at: new Date(), ...entryOf(line, severity) });
    if (this.lines.length > LINES) this.lines.shift();
  }
}

const entrySchema = z.looseObject({
  severity: z.enum(["INFO", "WARNING", "ERROR"]),
  message: z.string(),
});

/** The job writes JSON. What Node.js says when it cannot start is plain text. */
function entryOf(line: string, severity: JobLine["severity"]): Omit<JobLine, "number" | "at"> {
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
