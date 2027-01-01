/** An evaluation that somebody starts in a terminal and waits for. */

import {
  adminSettings,
  createChatEvaluation,
  Database,
  describeChatEvaluation,
  type ChatEvaluationDetail,
  type NewChatEvaluation,
} from "@af/admin-api";
import { isLong, PAIRS, TEST_CHATS } from "@af/chat-cases";
import { keepLease, workOff } from "@af/core";
import { z } from "zod";
import { startEvaluator, type EvaluatorInput } from "./run";
import { modelsOf, type Settings } from "./settings";

export const say = (text: string) => void process.stdout.write(text + "\n");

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

/** What somebody typed after the command. */
export interface Options {
  /** Areas or single test chats. */
  words: string[];
  name: string;
  tries: string;
  model?: string | undefined;
  person?: string | undefined;
  judge?: string | undefined;
  "try-judge"?: string | undefined;
}

function wanted(
  { words, name, tries, "try-judge": candidate, ...roles }: Options,
  settings: Settings,
): NewChatEvaluation {
  const [usual = ""] = modelsOf(settings);
  const base = { name, tries: z.coerce.number().int().min(1).max(5).parse(tries) };
  if (candidate) return { ...base, kind: "judges", judge: candidate };
  const { model = usual, person = usual, judge = usual } = roles;
  return { ...base, kind: "chats", tests: chosen(words), model, person, judge };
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
export async function holdFromTerminal(
  options: Options,
  settings: Settings,
  input: (log: EvaluatorInput["log"], evaluation: string) => EvaluatorInput,
  stopped: AbortSignal,
): Promise<ChatEvaluationDetail> {
  const database = new Database(adminSettings.parse(settings), 2);
  try {
    const asked = wanted(options, settings);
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
      await workOff(await startEvaluator(work), {
        open: () => work.store.open(),
        stopped: AbortSignal.any([stopped, lease.lost]),
      });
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
