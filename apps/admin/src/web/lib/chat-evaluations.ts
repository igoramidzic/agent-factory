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
    text: "Somebody stopped it. The rest can go on at any time.",
  },
  closed: {
    label: "Stopped",
    icon: UnplugIcon,
    tone: "quiet",
    text: "Whatever ran it was closed. The rest can go on at any time.",
  },
  limit: {
    label: "Provider’s limit reached",
    icon: CircleAlertIcon,
    tone: "bad",
    text: "The account of a model’s provider has used up what it may. Raise the limit there, or wait until it begins anew, and let this go on.",
  },
  key: {
    label: "Provider refused the key",
    icon: KeyRoundIcon,
    tone: "bad",
    text: "The provider of a model does not let this account in. Look at its key and its rights, and let this go on.",
  },
};

export const CHAT_OBSTACLES: Record<ChatObstacle, string> = {
  provider: "The provider of a model did not answer, also not on later tries.",
  unknown_model: "The provider does not know one of the models.",
  needs: "This machine lacks something that it needs, such as a sandbox for commands.",
  no_test: "This test chat is not there any more.",
  person: "The model that played the person did not keep to its brief, also not on later tries.",
  unknown: "Something on this machine kept it from running. The log of the evaluator says what.",
};

/** One try of a test chat, or of a chat that a judge grades. */
export function tryWord({
  status,
  right,
  reason,
  unclear,
}: Pick<ChatTry, "status" | "right" | "reason" | "unclear">): Word {
  if (status === "queued") return { label: "Waits", icon: Clock3Icon, tone: "quiet" };
  if (status === "running") return { label: "Running", icon: ActivityIcon, tone: "busy" };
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
    : { label: "Running", icon: ActivityIcon, tone: "busy" };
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
  ...(skipped ? [`${count(skipped, "short chat")} did not fit this machine.`] : []),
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
