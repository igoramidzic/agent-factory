/** Whether the latest changes were evaluated, in words that say what to do next. */

import {
  ActivityIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
} from "lucide-react";
import type { LatestChats, LatestReviews, LatestState } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "../api";
import { chatTitleOf } from "../chat-evaluations/names";
import { count, formatDate, formatNumber, listOf } from "../format";
import { to } from "../links";
import { changeLine } from "../review-evaluations/comparison";
import { calledAlone, titleOf } from "../review-evaluations/names";
import type { Word } from "../words";

export interface Status {
  word: Word;
  title: string;
  text: string;
  /** What is new since the last evaluation, each in a line. */
  changes: string[];
  /** The next thing to do. */
  action: { label: string; to: string } | null;
}

const WORDS: Record<LatestState | "partly", Word> = {
  unknown: { label: "Not known", icon: CircleHelpIcon, tone: "quiet" },
  changed: { label: "Not evaluated", icon: CircleAlertIcon, tone: "warn" },
  running: { label: "Running", icon: ActivityIcon, tone: "busy" },
  stopped: { label: "Not over", icon: CircleAlertIcon, tone: "warn" },
  partly: { label: "Evaluated in part", icon: CircleDashedIcon, tone: "warn" },
  evaluated: { label: "Evaluated", icon: CircleCheckIcon, tone: "good" },
  reported: { label: "Evaluated", icon: CircleCheckIcon, tone: "good" },
};
/** With less than this, too much was left out. Some tests need what not every machine has. */
const MOSTLY = 0.8;
const isMost = ({ count, of }: { count: number; of: number }) => count >= MOSTLY * of;

const sentences = (...all: (string | false | null | undefined)[]) => all.filter(Boolean).join(" ");
const some = ({ count, of }: { count: number; of: number }) =>
  count === of ? `all ${formatNumber(of)}` : `${formatNumber(count)} of ${formatNumber(of)}`;

/** `it`: what may have changed, and `are`: the verb that goes with it. */
const TITLES: Record<LatestState | "partly", string> = {
  unknown: "Nobody can say yet whether the latest %s were evaluated",
  changed: "The latest %s have not been evaluated yet",
  running: "The latest %s are being evaluated now",
  stopped: "The evaluation of the latest %s is not over",
  partly: "The latest %s have only been evaluated in part",
  evaluated: "The latest %s have been evaluated",
  reported: "The latest %s have been evaluated",
};
const titleIn = (state: keyof typeof TITLES, what: string) => TITLES[state].replace("%s", what);

/** What to do in each state. The words are the same for both evaluators, and the places are not. */
function actionIn(
  state: LatestState,
  { evaluation, report }: { evaluation: { id: string } | null; report: { id: string } | null },
  places: {
    begin: string;
    evaluation: (id: string) => string;
    report: (id: string) => string;
    write: (id: string) => string;
  },
): Status["action"] {
  if (state === "changed") return { label: "Evaluate them", to: places.begin };
  if (state === "reported" && report)
    return { label: "Open the report", to: places.report(report.id) };
  if (!evaluation) return null;
  return state === "evaluated"
    ? { label: "Make a report", to: places.write(evaluation.id) }
    : { label: "Go to the evaluation", to: places.evaluation(evaluation.id) };
}

export function reviewStatusOf(latest: Json<LatestReviews>): Status {
  const { state, inUse, evaluation, sameModel, covered, before, changes } = latest;
  const over = state === "evaluated" || state === "reported";
  const shown = over && !isMost(covered) ? "partly" : state;
  const text = {
    unknown: "Auto review has not said yet which instructions it uses. It does so when it starts.",
    changed: !before
      ? "No evaluation of auto review is over yet, so there is nothing that says how well it reviews."
      : changes
        ? `${count(changes.length, "part")} of what the reviewer is told changed since the last evaluation.`
        : "What the reviewer is told changed since the last evaluation.",
    running: evaluation && `“${titleOf(evaluation)}” is trying them.`,
    stopped: evaluation && `“${titleOf(evaluation)}” stopped before its last review. It can go on.`,
    evaluated: "",
    reported: "",
  }[state];
  return {
    word: WORDS[shown],
    title: titleIn(shown, "instructions of auto review"),
    text: over
      ? sentences(
          `${calledAlone(evaluation!)} reviewed ${some(covered)} test pull requests with them.`,
          !sameModel &&
            inUse &&
            `Real requests are reviewed by ${calledAlone(inUse)}, which was not tried with them.`,
          state === "evaluated" && "There is no report on it yet.",
        )
      : (text ?? ""),
    changes: over ? [] : (changes ?? []).map(changeLine),
    action: actionIn(state, latest, {
      begin: to.newEvaluation(),
      evaluation: to.evaluation,
      report: to.report,
      write: to.newReport,
    }),
  };
}

export function chatStatusOf(latest: Json<LatestChats>): Status {
  const { state, evaluation, covered, before, commits, uncommitted } = latest;
  const over = state === "evaluated" || state === "reported";
  const shown = over && !(isMost(covered.short) && isMost(covered.long)) ? "partly" : state;
  const since = before && `the evaluation of ${formatDate(before.createdAt)}`;
  const came = [
    ...(commits?.length ? [count(commits.length, "commit")] : []),
    ...(uncommitted.length ? [`${count(uncommitted.length, "file")} without a commit`] : []),
  ];
  const text = {
    unknown:
      "The source code of the app is not here, so nobody can tell whether it changed since the last evaluation.",
    changed: !before
      ? "No evaluation of the chats is over yet, so there is nothing that says how well they work."
      : came.length
        ? `${listOf(came)} changed the code that the chats run on since ${since}.`
        : `The code that the chats run on is not the same as in ${since}.`,
    running: evaluation && `“${chatTitleOf({ ...evaluation, kind: "chats" })}” is trying them.`,
    stopped:
      evaluation &&
      `“${chatTitleOf({ ...evaluation, kind: "chats" })}” stopped before its last test chat. It can go on.`,
    evaluated: "",
    reported: "",
  }[state];
  return {
    word: WORDS[shown],
    title: titleIn(shown, "changes to the chats"),
    text: over
      ? sentences(
          `${modelName(evaluation!.model!)} held ${some(covered.short)} short and ${some(covered.long)} long test chats with them.`,
          state === "evaluated" && "There is no report on it yet.",
        )
      : (text ?? ""),
    changes: over
      ? []
      : [
          ...(commits ?? []).map(({ id, subject }) => `${subject} \`${id.slice(0, 8)}\``),
          ...uncommitted.map((path) => `No commit yet: \`${path}\``),
        ],
    action: actionIn(state, latest, {
      begin: to.newChatEvaluation(),
      evaluation: to.chatEvaluation,
      report: to.chatReport,
      write: to.newChatReport,
    }),
  };
}
