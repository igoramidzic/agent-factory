/** Reports as the two evaluators keep them, made into documents. */

import type { ChatContent, MOST_COMPARED, ReviewReport } from "@af/admin-api";
import type { Json } from "../api";
import { chatComparisonFileOf, chatComparisonOf } from "../chat-evaluations/comparison";
import { chatTitleOf } from "../chat-evaluations/names";
import { chatRankingOf } from "../chat-evaluations/ranking";
import { chatDocumentOf, chatFileOf } from "../chat-evaluations/report";
import { count } from "../format";
import { comparisonFileOf, comparisonOf } from "../review-evaluations/comparison";
import { titleOf } from "../review-evaluations/names";
import { rankingOf } from "../review-evaluations/ranking";
import { documentOf, fileNameOf } from "../review-evaluations/report";
import { fileOf } from "../review-evaluations/tables";
import { versionNames } from "../review-evaluations/versions";
import { dayOf, slugOf, type ReportDocument } from "./document";

/** So many evaluations fit beside each other in one report. */
export const MOST: typeof MOST_COMPARED = 4;

/** A report in words, and what else one has to know of it. */
export interface Made {
  document: ReportDocument;
  /** What its file is called. */
  file: string;
  /** What it is about, in its order. */
  subjects: { id: string; name: string }[];
}

const severalOf = (all: { createdAt: string }[]) => [
  count(all.length, "evaluation"),
  dayOf(
    all
      .map(({ createdAt }) => createdAt)
      .toSorted()
      .at(-1)!,
  ),
];

export function reviewReportOf(content: Json<ReviewReport>): Made {
  const nameOf = versionNames(content.versions);
  const subjects = (all: Parameters<typeof fileNameOf>[0]["evaluation"][]) =>
    all.map((one) => ({ id: one.id, name: titleOf(one) }));
  switch (content.kind) {
    case "report":
      return {
        document: documentOf(content.report, nameOf),
        file: fileNameOf(content.report, nameOf),
        subjects: subjects([content.report.evaluation]),
      };
    case "comparison": {
      const { base, next } = content.comparison;
      return {
        document: comparisonOf(content.comparison, nameOf),
        file: comparisonFileOf(content.comparison, nameOf),
        subjects: subjects([next, base]),
      };
    }
    case "ranking": {
      const all = content.ranking.ranked.map(({ evaluation }) => evaluation);
      return {
        document: rankingOf(content.ranking, nameOf),
        file: fileOf(...severalOf(all)),
        subjects: subjects(all),
      };
    }
  }
}

export function chatReportOf(content: Json<ChatContent>): Made {
  const subjects = (all: (Parameters<typeof chatTitleOf>[0] & { id: string })[]) =>
    all.map((one) => ({ id: one.id, name: chatTitleOf(one) }));
  switch (content.kind) {
    case "report":
      return {
        document: chatDocumentOf(content.report),
        file: chatFileOf(content.report.evaluation),
        subjects: subjects([content.report.evaluation]),
      };
    case "comparison": {
      const { base, next } = content.comparison;
      return {
        document: chatComparisonOf(content.comparison),
        file: chatComparisonFileOf(content.comparison),
        subjects: subjects([next, base]),
      };
    }
    case "ranking": {
      const all = content.ranking.ranked.map(({ evaluation }) => evaluation);
      return {
        document: chatRankingOf(content.ranking),
        file: slugOf("chats", ...severalOf(all)),
        subjects: subjects(all),
      };
    }
  }
}

/**
 * The same under the name that somebody gave it, with the day it is from, and without links. What they lead to can have
 * changed since, or be gone.
 */
export function kept(
  { document, file, subjects }: Made,
  { name, createdAt }: { name: string; createdAt: string },
): Made {
  const { title, about, details } = document;
  return {
    subjects,
    file: name ? slugOf(name) || file : file,
    document: {
      ...document,
      title: name || title,
      about: `${name && `${title}. `}${about} Saved on ${dayOf(createdAt)}.`,
      details: details.map(({ title, sections }) => ({
        title,
        sections: sections.map(({ link: _, ...section }) => section),
      })),
    },
  };
}
