/** The pages as a tree: three parts, the pages of each, and those of the two evaluators. */

import type { Area, AppInfo } from "@af/admin-api";
import { to } from "@/lib/links";

export interface Entry {
  label: string;
  to: string;
  /** Pages of one thing that belong to it, besides its own. */
  also?: RegExp;
  /** Only where the chats can be evaluated. */
  evaluator?: true;
  entries?: Entry[];
}

export interface Section extends Entry {
  area: Exclude<Area, "evaluator">;
  entries: Entry[];
}

export const SECTIONS: Section[] = [
  {
    area: "index",
    label: "Codebase index",
    to: to.index,
    entries: [
      { label: "Repositories", to: to.repositories(), also: /^\/index\/repositories\// },
      { label: "Names", to: to.names(), also: /^\/index\/name$/ },
      { label: "What a chat gets", to: to.answers() },
      { label: "Runs", to: to.runs },
      { label: "Settings", to: to.indexSettings },
    ],
  },
  {
    area: "reviews",
    label: "Auto review",
    to: to.autoReview,
    entries: [
      { label: "Queue", to: to.queue },
      { label: "Reviews", to: to.reviews(), also: /^\/reviews\/request\// },
      { label: "Findings", to: to.findings() },
      { label: "Feedback", to: to.feedback },
      { label: "Usage", to: to.reviewUsage },
      { label: "Failures", to: to.reviewFailures },
      { label: "Repositories", to: to.watchedRepositories },
      {
        label: "Evaluator",
        to: to.evaluations(),
        also: /^\/reviews\/evaluations\//,
        entries: [
          { label: "Report", to: to.report() },
          { label: "Compare", to: to.compare() },
          { label: "Models", to: to.models },
          {
            label: "Instructions",
            to: to.instructions(),
            also: /^\/reviews\/evaluations\/instructions\//,
          },
          {
            label: "Test pull requests",
            to: to.tests(),
            also: /^\/reviews\/evaluations\/test$/,
          },
          { label: "Grading", to: to.grading() },
        ],
      },
      { label: "Settings", to: to.reviewSettings },
    ],
  },
  {
    area: "chats",
    label: "Chats",
    to: to.chats,
    entries: [
      { label: "Activity", to: to.activity() },
      { label: "Usage", to: to.usage },
      { label: "Failures", to: to.chatFailures },
      {
        label: "Evaluator",
        to: to.chatEvaluations(),
        also: /^\/chats\/evaluations\//,
        evaluator: true,
        entries: [
          { label: "Report", to: to.chatReport() },
          { label: "Compare", to: to.chatComparison() },
          { label: "Test chats", to: to.testChats() },
          { label: "Grading", to: to.chatGrading() },
        ],
      },
    ],
  },
];

/** Whether a page is there where this app runs. */
export const isThere = ({ evaluator }: Entry, app: Pick<AppInfo, "evaluator">) =>
  !evaluator || app.evaluator;

/** Whether an address is a page's own, or that of something that belongs to it. */
export const holds = ({ to, also }: Entry, pathname: string) =>
  pathname === to || !!also?.test(pathname);

/** The entries from a part down to the one that an address belongs to. */
export function placeOf(pathname: string): Entry[] {
  for (const section of SECTIONS) {
    if (pathname === section.to) return [section];
    const entry = section.entries.find((entry) => holds(entry, pathname));
    if (!entry) continue;
    const inner = entry.entries?.find((inner) => holds(inner, pathname));
    return [section, entry, ...(inner ? [inner] : [])];
  }
  return [];
}
