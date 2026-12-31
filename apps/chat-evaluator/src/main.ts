/**
 * Holds test chats with the real chat service, to see whether everything in it works and how well the
 * agent works with somebody. Without `--waiting` it starts an evaluation of its own, prints what came
 * out, and ends with 1 if a short chat is broken or not all of it was held.
 */

import { parseArgs } from "node:util";
import {
  adminSettings,
  createChatEvaluation,
  Database,
  describeChatEvaluation,
  type ChatEvaluationDetail,
  type NewChatEvaluation,
} from "@af/admin-api";
import { AREAS, isLong, PAIRS, TEST_CHATS } from "@af/chat-cases";
import { ChatCode, type CodeState } from "@af/chat-cases/code";
import { keepLease, loadDotEnvAtStart } from "@af/core";
import { CLAUDE_CODE } from "@af/core/model-name";
import { createModelRegistry } from "@af/models";
import { createClaudeCode } from "@af/models/claude-code";
import { startTracing } from "@af/tracing";
import { z } from "zod";
import { openDatabase } from "./database";
import { lacksOf } from "./lacks";
import { report } from "./report";
import { workOff, type EvaluatorInput } from "./run";
import { serve } from "./serve";
import { modelsOf, readSettings, type Settings } from "./settings";
import { TrialStore } from "./store";
import { sweep } from "./world/service";

const USAGE = `Holds test chats with the real chat service and says how they went.

  pnpm chat-evaluator                       all short ones: does everything work?
  pnpm chat-evaluator long                  all long ones, which a model grades
  pnpm chat-evaluator jira long-triage      only an area, or a single test chat
  pnpm chat-evaluator --model google:<name> the model that answers. The one that chats begin with
                                            unless you say so
  pnpm chat-evaluator --person google:<name> --judge google:<name>
                                            who plays the person in long chats, and who grades them.
                                            The same model unless you say so
  pnpm chat-evaluator --tries 3             each of them so often. Do this before a release
  pnpm chat-evaluator --try-judge google:<name>
                                            how often a model grades right
  pnpm chat-evaluator --list                what there is

Areas: ${Object.keys(AREAS).join(", ")}
`;

/** One line of JSON each, as the admin app reads them. */
const write = (severity: "INFO" | "WARNING" | "ERROR", message: string, fields: object = {}) =>
  void process.stdout.write(JSON.stringify({ severity, message, ...fields }) + "\n");
const say = (text: string) => void process.stdout.write(text + "\n");

/** The commit that is checked out, with a mark if files of the chats differ from it. */
const revisionOf = ({ revision, changed }: CodeState) =>
  revision && revision + (changed.length ? "+changes" : "");

/** The test chats that these words name. All short ones, without any. */
function chosen(words: string[]): string[] {
  const wanted = words.length ? words : ["short"];
  const names = (word: string) =>
    TEST_CHATS.filter(
      (test) => test.id === word || test.area === word || (word === "short" && !isLong(test)),
    );
  const unknown = wanted.filter((word) => !names(word).length);
  if (unknown.length) throw new Error(`There is no ${unknown.join(", ")}. Try --list.`);
  const ids = new Set(wanted.flatMap((word) => names(word).map(({ id }) => id)));
  return [...ids];
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" },
    person: { type: "string" },
    judge: { type: "string" },
    "try-judge": { type: "string" },
    tries: { type: "string", default: "1" },
    name: { type: "string", default: "" },
    list: { type: "boolean", default: false },
    /** Holds what others have started, and says it in lines for a program. */
    waiting: { type: "boolean", default: false },
    /** The same, but it stays and waits for more. This is how it runs beside the chats of a deployment. */
    serve: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

/** Whether a program reads what it says, and no person at a terminal. */
const forProgram = values.waiting || values.serve;

async function main(stopped: AbortSignal) {
  if (values.help) return say(USAGE);
  if (values.list)
    return TEST_CHATS.forEach(({ id, area, title }) =>
      say(`${area.padEnd(11)} ${id.padEnd(24)} ${title}`),
    );
  loadDotEnvAtStart();
  const settings = readSettings();
  const { pool, prepare } = openDatabase(settings);
  const registry = createModelRegistry(settings);
  const claude = createClaudeCode();
  const tested = await new ChatCode().now();
  const input = (log: EvaluatorInput["log"], evaluation?: string): EvaluatorInput => ({
    store: new TrialStore(pool, evaluation),
    db: pool,
    env: process.env,
    models: {
      languageModel: (name) =>
        name.startsWith(CLAUDE_CODE)
          ? // The person and the judge hand in one thing, and do not come back.
            claude.languageModel(name.slice(CLAUDE_CODE.length), { once: true })
          : registry.languageModel(name),
    },
    tests: TEST_CHATS,
    pairs: PAIRS,
    lacks: lacksOf(settings),
    atOnce: settings.AF_CHAT_EVALUATOR_MAX,
    revision: tested && revisionOf(tested),
    code: tested?.code ?? null,
    log,
  });
  const lines: EvaluatorInput["log"] = (level, fields, message) =>
    write(level === "warn" ? "WARNING" : "INFO", message, fields);
  const tracing = startTracing(
    settings,
    "chat-evaluator",
    forProgram ? lines : (_, __, message) => say(message),
  );
  tracing.check();
  try {
    await prepare();
    if (values.serve) {
      await serve(input(lines), stopped);
      return write("INFO", "Stopped");
    }
    const left = await sweep(pool);
    if (values.waiting) {
      if (left) write("INFO", "Removed what killed test chats had left", { schemas: left });
      await workOff(input(lines), stopped);
      return write("INFO", stopped.aborted ? "Stopped" : "Nothing is left to run");
    }
    const evaluation = await hold(settings, input, stopped);
    say(report(evaluation));
    const { state, short } = evaluation;
    if (state !== "finished" || (short && short.passed !== true)) process.exitCode = 1;
  } finally {
    claude.stop();
    await Promise.all([pool.end(), tracing.stop()]);
  }
}

function wanted(settings: Settings): NewChatEvaluation {
  const [usual = ""] = modelsOf(settings);
  const base = {
    name: values.name,
    tries: z.coerce.number().int().min(1).max(5).parse(values.tries),
  };
  const judge = values["try-judge"];
  if (judge) return { ...base, kind: "judges", judge };
  const tests = chosen(positionals);
  return {
    ...base,
    kind: "chats",
    tests,
    model: values.model ?? usual,
    person: values.person ?? usual,
    judge: values.judge ?? usual,
  };
}

/** What `startEvaluator` says of a test chat. */
interface Line {
  test: string;
  result: string;
  seconds: number;
  wrong: string[];
  reason: string;
  met: number;
  missed: number;
  unclear: number;
}

/** Starts an evaluation that only this terminal holds, and stays until it is over. */
async function hold(
  settings: Settings,
  input: (log: EvaluatorInput["log"], evaluation: string) => EvaluatorInput,
  stopped: AbortSignal,
): Promise<ChatEvaluationDetail> {
  const database = new Database(adminSettings.parse(settings), 2);
  try {
    const asked = wanted(settings);
    const { id } = await createChatEvaluation(database, asked, {
      by: null,
      available: modelsOf(settings),
      works: false,
      held: true,
    });
    const times = asked.tries > 1 ? `, ${asked.tries} times each` : "";
    say(
      asked.kind === "judges"
        ? `Trying ${asked.judge} on ${2 * PAIRS.length} chats whose grade is known${times}.`
        : `Holding ${asked.tests.length} test ${asked.tests.length === 1 ? "chat" : "chats"} with ${asked.model}${times}, ${settings.AF_CHAT_EVALUATOR_MAX} at a time.`,
    );
    const work = input((_, fields, message) => {
      const { test = "", result, seconds, wrong = [], reason, ...line } = fields as Partial<Line>;
      const what = test.padEnd(24);
      if (line.met !== undefined)
        say(
          `${what} graded    ${line.met} met, ${line.missed} missed${line.unclear ? `, ${line.unclear} unclear` : ""}`,
        );
      else if (result)
        say(`${what} ${result.padEnd(9)} ${seconds === undefined ? "" : `${seconds} s`}`);
      else say(`${what} ${message}${reason ? ` (${reason})` : ""}`);
      for (const one of wrong) say(`    ${one.replace(/\s*\n\s*/g, " ")}`);
    }, id);
    const lease = keepLease(() => work.store.keep());
    try {
      await workOff(work, AbortSignal.any([stopped, lease.lost]));
    } finally {
      lease.end();
      // What is left can go on in the admin app from now on.
      await work.store.keep(0);
    }
    return await describeChatEvaluation(database, { id, works: false });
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
  if (forProgram) write("ERROR", text);
  else process.stderr.write(text + "\n");
  process.exitCode = 1;
}
