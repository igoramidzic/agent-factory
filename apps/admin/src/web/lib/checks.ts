/** What the pages say of the test chats: states in words, and what came out in a sentence. */

import {
  ActivityIcon,
  BanIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  Clock3Icon,
  KeyRoundIcon,
  OctagonXIcon,
  SkipForwardIcon,
  UnplugIcon,
  WavesIcon,
} from "lucide-react";
import type {
  CellState,
  CheckObstacle,
  CheckRun,
  CheckRunRow,
  CheckStop,
  CheckTally,
  CheckTry,
  ToolRow,
} from "@af/admin-api";
import { modelNames } from "@af/core/model-name";
import type { Json } from "./api";
import { listOf } from "./evaluations";
import { count, formatNumber } from "./format";
import type { Word } from "./words";

export const CELL_WORDS: Record<CellState, Word> = {
  works: { label: "Works", icon: CircleCheckIcon, tone: "good" },
  unsteady: { label: "Works, not each time", icon: WavesIcon, tone: "warn" },
  broken: { label: "Broken", icon: OctagonXIcon, tone: "bad" },
  open: { label: "Not over yet", icon: Clock3Icon, tone: "quiet" },
  skipped: { label: "Left out", icon: SkipForwardIcon, tone: "quiet" },
  unknown: { label: "Could not be held", icon: CircleAlertIcon, tone: "warn" },
};

export const TOOL_WORDS: Record<ToolRow["state"], Word> = {
  works: { label: "Answered", icon: CheckIcon, tone: "good" },
  fails: { label: "Every call failed", icon: OctagonXIcon, tone: "bad" },
  unused: { label: "Nobody called it", icon: CircleAlertIcon, tone: "warn" },
  open: { label: "Not called yet", icon: Clock3Icon, tone: "quiet" },
  left: { label: "Not part of this run", icon: CircleDashedIcon, tone: "quiet" },
};

const STOPPED: Record<CheckStop, Word> = {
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
    text: "The account of the model’s provider has used up what it may. Raise the limit there, or wait until it begins anew, and let this go on.",
  },
  key: {
    label: "Provider refused the key",
    icon: KeyRoundIcon,
    tone: "bad",
    text: "The provider of the model does not let this account in. Look at its key and its rights, and let this go on.",
  },
};

export const OBSTACLES: Record<CheckObstacle, string> = {
  provider: "The provider of the model did not answer, also not on later tries.",
  unknown_model: "The provider does not know this model.",
  needs: "This machine lacks something that it needs, such as a sandbox for commands.",
  no_test: "This test chat is not there any more.",
  unknown: "Something on this machine kept it from running. The log of the runner says what.",
};

/** One try of a test chat. */
export function tryWord({ status, result, reason }: Json<Omit<CheckTry, "id" | "repeat">>): Word {
  if (status === "queued") return { label: "Waits", icon: Clock3Icon, tone: "quiet" };
  if (status === "running") return { label: "Running", icon: ActivityIcon, tone: "busy" };
  if (status === "failed") return CELL_WORDS[reason === "needs" ? "skipped" : "unknown"];
  if (result === "passed") return { label: "Passed", icon: CircleCheckIcon, tone: "good" };
  return result === "error"
    ? { label: "Something broke", icon: OctagonXIcon, tone: "bad" }
    : { label: "Did something else", icon: CircleAlertIcon, tone: "bad" };
}

const EMPTY: CheckTally = { works: 0, unsteady: 0, broken: 0, open: 0, skipped: 0, unknown: 0 };
export const tallyOf = (models: Json<CheckRunRow>["models"]): CheckTally =>
  models.reduce<CheckTally>((sum, { tally }) => {
    const states = Object.keys(sum) as CellState[];
    return Object.fromEntries(
      states.map((state) => [state, sum[state] + tally[state]]),
    ) as unknown as CheckTally;
  }, EMPTY);

/** How a run is doing, or what came out of it. */
export function runWord({
  state,
  stopped,
  passed,
  models,
}: Pick<Json<CheckRunRow>, "state" | "stopped" | "passed" | "models">): Word {
  if (state === "stopped") return STOPPED[stopped ?? "person"];
  if (state === "running")
    return stopped
      ? { label: "Stopping", icon: ActivityIcon, tone: "busy" }
      : { label: "Running", icon: ActivityIcon, tone: "busy" };
  if (passed) return { label: "Everything works", icon: CircleCheckIcon, tone: "good" };
  const { broken } = tallyOf(models);
  return broken
    ? { label: `${formatNumber(broken)} broken`, icon: OctagonXIcon, tone: "bad" }
    : { label: "Not all held", icon: CircleAlertIcon, tone: "warn" };
}

/** A run without a name of its own is called after what is in it. */
export const checksTitle = ({
  name,
  tests,
  models,
}: Pick<Json<CheckRunRow>, "name" | "tests" | "models">): string =>
  name ||
  `${count(tests, "test chat")} with ${models.length > 2 ? count(models.length, "model") : listOf([...modelNames(models.map(({ model }) => model)).values()])}`;

const PARTS: [CellState, string][] = [
  ["broken", "broken"],
  ["unsteady", "unsteady"],
  ["unknown", "not held"],
  ["skipped", "left out"],
  ["works", "work"],
];
/** "2 broken, 1 unsteady, 54 work". */
export const partsOf = (tally: CheckTally): string =>
  PARTS.filter(([state]) => tally[state])
    .map(([state, label]) => `${formatNumber(tally[state])} ${label}`)
    .join(", ");

/** What came out of a run, as a sentence. Null: nothing yet. */
export function outcomeOf({
  passed,
  models,
  state,
}: Pick<Json<CheckRunRow>, "passed" | "models"> & Pick<CheckRun, "state">): string | null {
  const { broken, unsteady, unknown, works, skipped } = tallyOf(models);
  if (broken)
    return `${count(broken, "test chat")} ${broken === 1 ? "is" : "are"} broken. Look at what happened in ${broken === 1 ? "it" : "them"} below.`;
  if (state !== "finished") return works ? "Nothing is broken so far." : null;
  if (!passed)
    return `${count(unknown, "test chat")} could not be held, so not everything is known.`;
  return [
    `${count(works + unsteady, "test chat")} passed.`,
    ...(unsteady ? [`${count(unsteady, "test chat")} did not pass each time.`] : []),
    ...(skipped ? [`${count(skipped, "test chat")} did not fit this machine.`] : []),
  ].join(" ");
}
