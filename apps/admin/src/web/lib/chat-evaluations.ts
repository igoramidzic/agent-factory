/** What the pages say of the evaluations of the chats: names, states in words, and what a new one takes. */

import {
  ActivityIcon,
  BanIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  Clock3Icon,
  KeyRoundIcon,
  OctagonXIcon,
  SkipForwardIcon,
  UnplugIcon,
  WavesIcon,
} from "lucide-react";
import type {
  ChatEvaluation,
  ChatEvaluationRow,
  ChatObstacle,
  ChatRow,
  ChatSetup,
  ChatStanding,
  ChatStop,
  ChatTally,
  ChatTool,
  ChatTry,
  ChatUse,
  ChatVerdict,
  Tokens,
} from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "./api";
import { listOf } from "./evaluations";
import { count, formatNumber } from "./format";
import type { Word } from "./words";

type Named = Pick<ChatEvaluation, "name" | "kind" | "model" | "judge">;

/** The model that an evaluation is about. */
export const subjectOf = ({ kind, model, judge }: Omit<Named, "name">): string =>
  (kind === "judges" ? judge : model) ?? "";
/** An evaluation without a name of its own is called after its model. */
export const chatTitleOf = ({ name, ...rest }: Named): string => name || modelName(subjectOf(rest));

/** "57 short and 14 long chats". */
export function chatsOf({ short, long }: { short: number; long: number }): string {
  if (short && long) return `${formatNumber(short)} short and ${count(long, "long chat")}`;
  return long ? count(long, "long chat") : count(short, "short chat");
}

/** What it takes in: "Claude Opus 5.6, 57 short and 14 long chats, 3 tries each". */
export const chatSizeOf = (
  row: Pick<Json<ChatEvaluationRow>, "short" | "long" | "tries" | "trials"> & Named,
): string =>
  [
    // Else it is called like this already.
    ...(row.name ? [modelName(subjectOf(row))] : []),
    row.kind === "judges"
      ? count(row.trials.of / row.tries, "graded chat")
      : chatsOf({ short: row.short?.tests ?? 0, long: row.long?.tests ?? 0 }),
    ...(row.tries > 1 ? [`${row.tries} tries each`] : []),
  ].join(", ");

const RUNNING: Word = { label: "Running", icon: ActivityIcon, tone: "busy" };
const STANDINGS: Record<ChatStanding, Word> = {
  works: { label: "Works", icon: CircleCheckIcon, tone: "good" },
  unsteady: { label: "Works, not each time", icon: WavesIcon, tone: "warn" },
  broken: { label: "Broken", icon: OctagonXIcon, tone: "bad" },
  open: { label: "Not over yet", icon: Clock3Icon, tone: "quiet" },
  skipped: { label: "Left out", icon: SkipForwardIcon, tone: "quiet" },
  unknown: { label: "No result", icon: CircleAlertIcon, tone: "warn" },
};
/** A long chat asks for more than that the app works, so it is not broken when something is missing. */
const LONG_STANDINGS: Record<ChatStanding, Word> = {
  ...STANDINGS,
  works: { ...STANDINGS.works, label: "Done right" },
  unsteady: { ...STANDINGS.unsteady, label: "Right, not each time" },
  broken: { ...STANDINGS.broken, label: "Not right" },
};
export const standingWord = ({ state, long }: Pick<ChatRow, "state" | "long">): Word =>
  (long ? LONG_STANDINGS : STANDINGS)[state];

/** The same while it goes on: whether it is being held right now. */
export const rowWord = (row: Pick<ChatRow, "state" | "long" | "tries">): Word => {
  if (row.state !== "open") return standingWord(row);
  if (row.tries.some(({ status }) => status === "running")) return RUNNING;
  const { icon, tone } = STANDINGS.open;
  return row.tries.every(({ status }) => status === "queued")
    ? { label: "Waits", icon, tone }
    : STANDINGS.open;
};

/** How many of several things are right, and what is with the others. The worst of them marks it. */
function sumOf(right: number, all: number, verb: string, others: [number, string, Word][]): Word {
  const some = others.filter(([many]) => many);
  const worst = some[0]?.[2];
  return {
    label: [
      right === all
        ? `All ${formatNumber(all)} ${verb}`
        : `${formatNumber(right)} of ${formatNumber(all)} ${verb}`,
      ...some.map(([many, what]) => `${formatNumber(many)} ${what}`),
    ].join(", "),
    icon: worst?.icon ?? STANDINGS.works.icon,
    tone: worst?.tone ?? "good",
  };
}

/** What came of several test chats that belong together. */
export function areaWord(rows: ChatRow[]): Word {
  const words = rows.map(rowWord);
  const of = (state: ChatStanding) => rows.filter((row) => row.state === state).length;
  if (of("skipped") === rows.length) return STANDINGS.skipped;
  const running = words.includes(RUNNING);
  if (!running && of("open") === rows.length) return words[0]!;
  const long = rows.some((row) => row.long);
  return sumOf(of("works"), rows.length, long ? "done right" : "work", [
    [of("broken"), long ? "not right" : "broken", STANDINGS.broken],
    [of("unsteady"), "not each time", STANDINGS.unsteady],
    [of("unknown"), "without a result", STANDINGS.unknown],
    [of("open"), "to go", running ? RUNNING : STANDINGS.open],
    [of("skipped"), "left out", STANDINGS.skipped],
  ]);
}

/** What came of the tools that the agent was to use. */
export function toolsWord(tools: Pick<ChatTool, "state">[]): Word {
  const of = (which: ChatTool["state"]) => tools.filter(({ state }) => state === which).length;
  return sumOf(of("works"), tools.length, "answered", [
    [of("fails"), "failed each time", TOOL_WORDS.fails],
    [of("unused"), "not called", TOOL_WORDS.unused],
    [of("open"), "to go", STANDINGS.open],
  ]);
}

export const TOOL_WORDS: Record<ChatTool["state"], Word> = {
  works: { label: "Answered", icon: CheckIcon, tone: "good" },
  fails: { label: "Every call failed", icon: OctagonXIcon, tone: "bad" },
  unused: { label: "Nobody called it", icon: CircleAlertIcon, tone: "warn" },
  open: { label: "Not called yet", icon: Clock3Icon, tone: "quiet" },
  left: { label: "Not part of this evaluation", icon: CircleDashedIcon, tone: "quiet" },
};

/** Whether something that had to hold does. */
export const VERDICTS: Record<ChatVerdict, Word> = {
  met: { label: "Holds", icon: CircleCheckIcon, tone: "good" },
  missed: { label: "Does not hold", icon: OctagonXIcon, tone: "bad" },
  unclear: { label: "Not sure", icon: CircleHelpIcon, tone: "warn" },
};

const STOPPED: Record<ChatStop, Word> = {
  person: {
    label: "Stopped",
    icon: BanIcon,
    tone: "quiet",
    text: "Somebody stopped it. You can continue at any time.",
  },
  closed: {
    label: "Stopped",
    icon: UnplugIcon,
    tone: "quiet",
    text: "The program that ran it was closed. You can continue at any time.",
  },
  limit: {
    label: "Provider’s limit reached",
    icon: CircleAlertIcon,
    tone: "bad",
    text: "The account at the model’s provider has reached its limit. Raise the limit or wait until it resets, then choose Go on.",
  },
  key: {
    label: "Provider refused the key",
    icon: KeyRoundIcon,
    tone: "bad",
    text: "The model’s provider rejected the key. Check the key and what it may access, then choose Go on.",
  },
};

export const CHAT_OBSTACLES: Record<ChatObstacle, string> = {
  provider: "The model’s provider did not answer, even after several tries.",
  unknown_model: "The provider does not know one of the models.",
  needs: "Something this chat needs is missing here, such as a sandbox to run commands.",
  no_test: "This test chat no longer exists.",
  person:
    "The model that played the person did not follow its instructions, even after several tries.",
  unknown: "Something went wrong in the evaluator. Its log says what.",
};

/** One try of a test chat, or of a chat that a judge grades. */
export function tryWord({
  status,
  right,
  reason,
  unclear,
}: Pick<ChatTry, "status" | "right" | "reason" | "unclear">): Word {
  if (status === "queued") return { label: "Waits", icon: Clock3Icon, tone: "quiet" };
  if (status === "running") return RUNNING;
  if (status === "failed") return STANDINGS[reason === "needs" ? "skipped" : "unknown"];
  if (!right) return { label: "Not right", icon: OctagonXIcon, tone: "bad" };
  return unclear
    ? { label: "Right so far, a person has to decide", icon: CircleHelpIcon, tone: "warn" }
    : { label: "Right", icon: CircleCheckIcon, tone: "good" };
}

/** How an evaluation is doing. */
export function chatWord({ state, stopped }: Pick<ChatEvaluation, "state" | "stopped">): Word {
  if (state === "stopped") return STOPPED[stopped ?? "person"];
  if (state === "finished") return { label: "Finished", icon: CircleCheckIcon, tone: "good" };
  return stopped
    ? {
        label: "Stopping",
        icon: ActivityIcon,
        tone: "busy",
        text: "What runs now ends within half a minute.",
      }
    : RUNNING;
}

/** Whether everything works, as far as the short chats tell. */
export function shortWord({ tally, passed }: { tally: ChatTally; passed: boolean | null }): Word {
  if (tally.broken)
    return { label: `${formatNumber(tally.broken)} broken`, icon: OctagonXIcon, tone: "bad" };
  if (passed) return { label: "Everything works", icon: CircleCheckIcon, tone: "good" };
  return passed === null
    ? { label: "Not over yet", icon: Clock3Icon, tone: "quiet" }
    : { label: "Not all held", icon: CircleAlertIcon, tone: "warn" };
}

const PARTS: [ChatStanding, string][] = [
  ["broken", "broken"],
  ["unsteady", "not each time"],
  ["unknown", "without a result"],
  ["skipped", "left out"],
  ["works", "work"],
];
/** "2 broken, 1 not each time, 54 work". */
export const tallyText = (tally: ChatTally): string =>
  PARTS.filter(([state]) => tally[state])
    .map(([state, label]) => `${formatNumber(tally[state])} ${label}`)
    .join(", ");

/** What came out of the short chats, as sentences. */
export const shortText = ({ works, unsteady, broken, skipped, unknown }: ChatTally): string[] => [
  ...(broken ? [`${count(broken, "short chat")} ${broken === 1 ? "is" : "are"} broken.`] : []),
  ...(works + unsteady
    ? [`${count(works + unsteady, "short chat")} ${works + unsteady === 1 ? "works" : "work"}.`]
    : []),
  ...(unsteady
    ? [`${formatNumber(unsteady)} of these did not work each time, which can be chance.`]
    : []),
  ...(skipped
    ? [
        `${count(skipped, "short chat")} ${skipped === 1 ? "was" : "were"} left out, because something it takes is missing here.`,
      ]
    : []),
  ...(unknown ? [`${count(unknown, "short chat")} came to no result.`] : []),
];

export interface ChatPart {
  label: string;
  model: string;
  tokens: Tokens;
}
/** Who used which tokens, for what they cost. Whoever had no part is left out. */
export const costParts = (
  { model, person, judge }: Pick<ChatEvaluation, "model" | "person" | "judge">,
  use: ChatUse,
): ChatPart[] =>
  (
    [
      ["Agent", model, use.agent],
      ["Person", person, use.person],
      ["Judge", judge, use.judge],
    ] as const
  ).flatMap(([label, model, tokens]) => (model ? [{ label, model, tokens }] : []));
export const usedBy = ({ agent, person, judge }: ChatUse): number =>
  [agent, person, judge].reduce((sum, { input, output }) => sum + input + output, 0);

const NOTHING: Tokens = { input: 0, cached: 0, output: 0 };
const summed = (all: Tokens[], times: number): Tokens =>
  all.reduce(
    (sum, { input, cached, output }) => ({
      input: sum.input + times * input,
      cached: sum.cached + times * cached,
      output: sum.output + times * output,
    }),
    NOTHING,
  );
/**
 * What an evaluation will take, from what the same test chats took the last times, whichever model it
 * was. `unknown`: test chats that nobody has held yet.
 */
export function chatEstimate(
  tests: Pick<Json<ChatSetup>["tests"][number], "use">[],
  tries: number,
): { use: ChatUse; unknown: number } {
  const uses = tests.flatMap(({ use }) => use ?? []);
  const of = (role: keyof ChatUse) =>
    summed(
      uses.map((use) => use[role]),
      tries,
    );
  return {
    use: { agent: of("agent"), person: of("person"), judge: of("judge") },
    unknown: tests.length - uses.length,
  };
}

/** "The person is played by Claude Sonnet 5.6 and Claude Opus 5.6 grades." */
export const rolesText = ({ person, judge }: Pick<ChatEvaluation, "person" | "judge">): string =>
  person && judge
    ? person === judge
      ? `${modelName(person)} plays the person and grades`
      : listOf([`${modelName(person)} plays the person`, `${modelName(judge)} grades`])
    : "";
