/** What a document about evaluations says, as plain lines with plain spaces. */

import type { ReportDocument, ReportPart } from "../src/web/lib/evaluations/document";
import { figuresTable } from "../src/web/lib/evaluations/markdown";

/** A line for each sentence, list item and row. */
const linesOf = (parts: ReportPart[]) =>
  parts.flatMap((part) => {
    if ("text" in part) return [part.text];
    if ("list" in part) return part.list;
    const { columns, rows } = "figures" in part ? figuresTable(part.figures) : part.table;
    return [
      columns.map(({ label }) => label),
      ...rows.map((cells) => cells.map((cell) => (typeof cell === "string" ? cell : cell.text))),
    ].map((cells) => cells.join(" | ").replaceAll("\u00a0", " "));
  });

const sectionsOf = ({ summary, details }: ReportDocument) => [
  ...summary,
  ...details.flatMap(({ sections }) => sections),
];

/** What is under a title. Undefined: there is no such section. */
export const under = (document: ReportDocument, title: string) => {
  const found = sectionsOf(document).find((one) => one.title === title);
  return found && linesOf(found.parts);
};

/** The word on each section while it is closed. */
export const briefsOf = (document: ReportDocument) =>
  Object.fromEntries(sectionsOf(document).map(({ title, brief }) => [title, brief]));
