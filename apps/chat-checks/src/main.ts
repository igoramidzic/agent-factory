/**
 * Holds test chats with the real chat service, to see whether everything in it works. Without
 * `--waiting` it starts a run of its own, prints what came out, and ends with 1 if anything is broken.
 */

import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
  adminSettings,
  createChecks,
  Database,
  describeChecks,
  type CheckRunDetail,
} from "@af/admin-api";
import { AREAS, TEST_CHATS, type Need } from "@af/chat-cases";
import { keepLease, loadDotEnvAtStart } from "@af/core";
import { z } from "zod";
import { openDatabase } from "./database";
import { report } from "./report";
import { workOff, type ChecksInput } from "./run";
import { modelsOf, readSettings, type Settings } from "./settings";
import { TrialStore } from "./store";
import { sweep } from "./world/service";

const USAGE = `Holds test chats with the real chat service and says what works.

  pnpm chat-checks                       all of them, with the model that chats begin with
  pnpm chat-checks jira search-code      only an area, or a single test chat
  pnpm chat-checks --model google:<name> with another model. Repeat it for several
  pnpm chat-checks --tries 5             up to so many tries for one that fails. 3 unless you say so
  pnpm chat-checks --every-try           all tries, also for what passes. Do this before a release
  pnpm chat-checks --list                what there is

Areas: ${Object.keys(AREAS).join(", ")}
`;

/** One line of JSON each, as the admin app reads them. */
const write = (severity: "INFO" | "WARNING" | "ERROR", message: string, fields: object = {}) =>
  void process.stdout.write(JSON.stringify({ severity, message, ...fields }) + "\n");
const say = (text: string) => void process.stdout.write(text + "\n");

function lacksOf({ AF_CHAT_SHELL: shell, AF_SANDBOX_PROVIDER, AF_CHAT_WEB: web }: Settings) {
  const lacks = new Set<Need>();
  if (!(shell ?? AF_SANDBOX_PROVIDER !== "process")) lacks.add("shell");
  if (!web) lacks.add("web");
  return lacks;
}

/** The commit that is checked out, with a mark if files differ from it. */
function revision(): string | null {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    return git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain") ? "+changes" : "");
  } catch {
    return null;
  }
}

/** The test chats that these words name. All, without any. */
function chosen(words: string[]): string[] {
  const unknown = words.filter((w) => !(w in AREAS) && !TEST_CHATS.some(({ id }) => id === w));
  if (unknown.length) throw new Error(`There is no ${unknown.join(", ")}. Try --list.`);
  return TEST_CHATS.filter(
    ({ id, area }) => !words.length || words.includes(id) || words.includes(area),
  ).map(({ id }) => id);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string", multiple: true },
    tries: { type: "string", default: "3" },
    "every-try": { type: "boolean", default: false },
    name: { type: "string", default: "" },
    list: { type: "boolean", default: false },
    /** Holds what others have started, and says it in lines for a program. */
    waiting: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

async function main(stopped: AbortSignal) {
  if (values.help) return say(USAGE);
  if (values.list)
    return TEST_CHATS.forEach(({ id, area, title }) =>
      say(`${area.padEnd(11)} ${id.padEnd(24)} ${title}`),
    );
  loadDotEnvAtStart();
  const settings = readSettings();
  const { pool, prepare } = openDatabase(settings);
  const input = (log: ChecksInput["log"], run?: string): ChecksInput => ({
    store: new TrialStore(pool, run),
    db: pool,
    env: process.env,
    tests: TEST_CHATS,
    lacks: lacksOf(settings),
    atOnce: settings.AF_CHAT_CHECKS_MAX,
    revision: revision(),
    log,
  });
  try {
    await prepare();
    const left = await sweep(pool);
    if (values.waiting) {
      if (left) write("INFO", "Removed what killed test chats had left", { schemas: left });
      await workOff(
        input((level, fields, message) =>
          write(level === "warn" ? "WARNING" : "INFO", message, fields),
        ),
        stopped,
      );
      return write("INFO", stopped.aborted ? "Stopped" : "Nothing is left to run");
    }
    const run = await hold(settings, input, stopped);
    say(report(run));
    if (run.passed !== true) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

/** What `startChecks` says of a test chat. */
interface Line {
  test: string;
  model: string;
  result: string;
  seconds: number;
  wrong: string[];
  reason: string;
}

/** Starts a run that only this terminal holds, and stays until it is over. */
async function hold(
  settings: Settings,
  input: (log: ChecksInput["log"], run: string) => ChecksInput,
  stopped: AbortSignal,
): Promise<CheckRunDetail> {
  const database = new Database(adminSettings.parse(settings), 2);
  try {
    const available = modelsOf(settings);
    const tests = chosen(positionals);
    const tries = z.coerce.number().int().min(1).max(5).parse(values.tries);
    const everyTry = values["every-try"];
    const models = values.model ?? available.slice(0, 1);
    const { id } = await createChecks(
      database,
      { name: values.name, models, tests, tries, everyTry },
      { by: null, available, works: false, held: true },
    );
    say(
      `Holding ${tests.length} test chats with ${models.join(", ")}, ${everyTry ? `${tries} times each, ` : ""}${settings.AF_CHAT_CHECKS_MAX} at a time.`,
    );
    const work = input((level, fields, message) => {
      const { test = "", model, result, seconds, wrong = [], reason } = fields as Partial<Line>;
      const what = `${test.padEnd(24)} ${models.length > 1 ? `${model} ` : ""}`;
      if (result) say(`${what}${result.padEnd(9)} ${seconds} s`);
      else say(`${what}${message}${reason ? ` (${reason})` : ""}`);
      for (const line of wrong) say(`    ${line.replace(/\s*\n\s*/g, " ")}`);
    }, id);
    const lease = keepLease(() => work.store.keep());
    try {
      await workOff(work, AbortSignal.any([stopped, lease.lost]));
    } finally {
      lease.end();
      // What is left can go on in the admin app from now on.
      await work.store.keep(0);
    }
    return await describeChecks(database, { id, works: false });
  } finally {
    await database.close();
  }
}

const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
try {
  await main(stop.signal);
} catch (error) {
  const text = error instanceof z.ZodError ? z.prettifyError(error) : String(error);
  if (values.waiting) write("ERROR", text);
  else process.stderr.write(text + "\n");
  process.exitCode = 1;
}
