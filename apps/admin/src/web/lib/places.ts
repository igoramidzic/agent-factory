/**
 * The pages as a tree: three parts, the pages of each, and those of the two evaluators. A group only
 * holds pages and is none itself, so that one row never means two things.
 */

import type { Area, AppInfo } from "@af/admin-api";
import { to } from "@/lib/links";

export interface Leaf {
  label: string;
  to: string;
  /** Pages of one thing that belong to it, besides its own. */
  also?: RegExp;
}
export interface Group {
  /** By which this browser remembers whether it is open. */
  id: string;
  label: string;
  /** Only where the chats can be evaluated. */
  evaluator?: true;
  /** The first one is a page, where the name of the group leads elsewhere. */
  entries: [Leaf, ...Entry[]];
}
export type Entry = Leaf | Group;
export interface Part extends Group {
  id: Exclude<Area, "evaluator">;
}

export const OVERVIEW: Leaf = { label: "Overview", to: to.overview };

export const PARTS: Part[] = [
  {
    id: "index",
    label: "Codebase index",
    entries: [
      { label: "Overview", to: to.index },
      { label: "Repositories", to: to.repositories(), also: /^\/index\/repositories\// },
      { label: "Names", to: to.names(), also: /^\/index\/name$/ },
      { label: "What a chat gets", to: to.answers() },
      { label: "Runs", to: to.runs },
      { label: "Settings", to: to.indexSettings },
    ],
  },
  {
    id: "reviews",
    label: "Auto review",
    entries: [
      { label: "Overview", to: to.autoReview },
      { label: "Queue", to: to.queue },
      { label: "Reviews", to: to.reviews(), also: /^\/reviews\/request\// },
      { label: "Findings", to: to.findings() },
      { label: "Feedback", to: to.feedback },
      { label: "Usage", to: to.reviewUsage },
      { label: "Failures", to: to.reviewFailures },
      { label: "Repositories", to: to.watchedRepositories },
      { label: "Settings", to: to.reviewSettings },
      {
        id: "reviews/evaluator",
        label: "Evaluator",
        entries: [
          {
            label: "Evaluations",
            to: to.evaluations(),
            also: /^\/reviews\/evaluations\/(?!reports\/|instructions\/|test$)/,
          },
          { label: "Reports", to: to.reports(), also: /^\/reviews\/evaluations\/reports\// },
          { label: "Models", to: to.models },
          {
            label: "Instructions",
            to: to.instructions(),
            also: /^\/reviews\/evaluations\/instructions\//,
          },
          { label: "Test pull requests", to: to.tests(), also: /^\/reviews\/evaluations\/test$/ },
          { label: "Grading", to: to.grading() },
        ],
      },
    ],
  },
  {
    id: "chats",
    label: "Chats",
    entries: [
      { label: "Overview", to: to.chats },
      { label: "Activity", to: to.activity() },
      { label: "Usage", to: to.usage },
      { label: "Failures", to: to.chatFailures },
      {
        id: "chats/evaluator",
        label: "Evaluator",
        evaluator: true,
        entries: [
          {
            label: "Evaluations",
            to: to.chatEvaluations(),
            also: /^\/chats\/evaluations\/(?!reports\/)/,
          },
          { label: "Reports", to: to.chatReports(), also: /^\/chats\/evaluations\/reports\// },
          { label: "Test chats", to: to.testChats() },
          { label: "Grading", to: to.chatGrading() },
        ],
      },
    ],
  },
];

export const isGroup = (entry: Entry): entry is Group => "entries" in entry;
/** Where the name of an entry leads: to its page, or to the first one in it. */
export const homeOf = (entry: Entry): string => (isGroup(entry) ? entry.entries[0].to : entry.to);

/** Whether a page is there where this app runs. */
export const isThere = (entry: Entry, app: Pick<AppInfo, "evaluator">) =>
  !isGroup(entry) || !entry.evaluator || app.evaluator;

/** The way down to the entry that meets a condition. Empty: there is none. */
function wayTo(entries: Entry[], meets: (leaf: Leaf) => boolean): Entry[] {
  for (const entry of entries) {
    if (!isGroup(entry)) {
      if (meets(entry)) return [entry];
      continue;
    }
    const way = wayTo(entry.entries, meets);
    if (way.length) return [entry, ...way];
  }
  return [];
}

/** The entries from a part down to the page that an address is, or that it belongs to. */
export function placeOf(pathname: string): Entry[] {
  const own = wayTo([OVERVIEW, ...PARTS], ({ to }) => to === pathname);
  return own.length ? own : wayTo(PARTS, ({ also }) => !!also?.test(pathname));
}
