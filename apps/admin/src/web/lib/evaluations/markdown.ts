/** A document about evaluations as a file of Markdown. */

import type {
  Figure,
  ReportCell,
  ReportDocument,
  ReportPart,
  ReportSection,
  ReportTable,
} from "./document";

/** A name that somebody typed must not turn into a tag, or end a cell. */
const plainly = (text: string) => text.replaceAll("<", "&lt;").replaceAll("\n", " ");
const cellText = (cell: ReportCell) =>
  plainly(typeof cell === "string" ? cell : cell.text).replaceAll("|", "\\|");

/** In a file, which has no tiles, each figure is a line of a table. */
export const figuresTable = (figures: Figure[]): ReportTable => ({
  columns: [{ label: "" }, { label: "Result", number: true }],
  rows: figures.map(({ label, value, hint }) => [label, hint ? `${value} (${hint})` : value]),
});

function markdownPart(part: ReportPart): string {
  if ("figures" in part) return markdownPart({ table: figuresTable(part.figures) });
  if ("text" in part) return plainly(part.text);
  if ("list" in part) return part.list.map((line) => `- ${plainly(line)}`).join("\n");
  const { columns, rows } = part.table;
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [
    line(columns.map(({ label }) => label || " ")),
    line(columns.map(({ number }) => (number ? "---:" : "---"))),
    ...rows.map((cells) => line(cells.map((cell) => cellText(cell) || " "))),
  ].join("\n");
}

/** The whole report as a file that wikis, chats and code hosts show well. */
export function markdownOf({ title, about, decisions, summary, details }: ReportDocument): string {
  const section = ({ title, parts }: ReportSection, level: string) =>
    [`${level} ${plainly(title)}`, ...parts.map(markdownPart)].join("\n\n");
  return (
    [
      `# ${plainly(title)}`,
      plainly(about),
      ...decisions.map(({ question, answer, text }) =>
        [`## ${question}`, `**${plainly(answer)}.** ${plainly(text.join(" "))}`].join("\n\n"),
      ),
      ...summary.map((one) => section(one, "##")),
      ...details.flatMap(({ title, sections }) => [
        `## ${title}`,
        ...sections.map((one) => section(one, "###")),
      ]),
    ].join("\n\n") + "\n"
  );
}
