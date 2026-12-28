import { sensitive } from "@af/core";

/** `high`: fix it before merging. `medium`: it should be fixed. `low`: worth knowing. */
export const FINDING_SEVERITIES = ["high", "medium", "low"] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

/**
 * `fixed`: a later commit settled it. `dismissed`: someone resolved its thread without a fix, or
 * the reviewer took it back.
 */
export type FindingState = "open" | "fixed" | "dismissed";

/** A changed file that was not read. `kind`: it is generated or binary. */
export interface OmittedFile {
  path: string;
  why: "kind" | "size" | "protected";
}

/**
 * What a review writes on a pull or merge request. The words come from a model that
 * read other people's code, so nothing in them may act on the host, load anything or hide
 * where it leads.
 */

/**
 * Opens every comment, unseen. It tells the reviewer's comments apart from people's, also where
 * only the start of a long one is read.
 */
const MARK = /^<!-- auto-review:(summary|[0-9a-f-]{36}) -->\s*/;
const markOf = (what: string) => `<!-- auto-review:${what} -->\n`;

/** What a comment of the reviewer is: its summary, or the ID of a finding. */
export const reviewMark = (body: string): string | undefined => MARK.exec(body)?.[1];

/** GitLab runs a line that starts like this as the account that posts it. */
const COMMAND = /^\s*\/[a-z]/i;
const secrets = new RegExp(sensitive.source, "gim");
/** A code fence, with what it stands in and what follows it. */
const FENCE = /^((?:\s|>|[-*+]\s|\d+[.)]\s)*)(`{3,}|~{3,})(.*)$/;
/** Code between backticks on one line, paired as Markdown pairs them. */
const CODE = /(?<![`\\])(`+)(?!`)(.*?[^`])\1(?!`)/g;
/**
 * What a host makes something of: an address becomes a link, a name a notification, and the
 * number of an issue or request a mention there.
 */
const ACTIVE =
  /\b(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>)]+|(?<![\w/&])(?:(?:[\w.-]+\/[\w./-]*[\w.-])?[#!]\d+\b|@\w(?:[\w./-]*\w)?)/gi;

const readable = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{C}\t\n]/gu, "")
    .replace(secrets, "[left out]");

/** A path, or a place in a file, as code. Its name can hold anything, also a line of its own. */
const code = (text: string) => "`" + readable(text).replace(/[`\s]+/g, " ") + "`";

const prose = (text: string) =>
  text
    // One that stands alone would pair with another further on, and turn what is code there
    // into live text.
    .replace(/`/g, "'")
    // No link, image or address of one, however its brackets are nested.
    .replace(/\](?=[(:[])/g, "] ")
    .replace(ACTIVE, "`$&`")
    .replace(/</g, "&lt;");

/** A line that a host shows as it is: words, and code between backticks. */
function inert(line: string): string {
  const parts: string[] = [];
  let end = 0;
  for (const match of line.matchAll(CODE)) {
    parts.push(prose(line.slice(end, match.index)), match[0]);
    end = match.index + match[0].length;
  }
  parts.push(prose(line.slice(end)));
  return (
    parts
      // Side by side, two pieces of code would be read as one, or as none.
      .reduce((text, part) => text + (/`$/.test(text) && /^`/.test(part) ? " " : "") + part)
      .replace(/^(\s*)\/(?=[a-z])/i, "$1\\/")
  );
}

/** A model's words, safe to post. Code blocks stay as they are, and always end. */
export function commentText(text: string, limit: number): string {
  const lines: string[] = [];
  let open = "";
  let left = limit;
  for (const whole of readable(text).trim().split("\n")) {
    if (left < 0) break;
    const line =
      whole.length > left
        ? `${whole.slice(0, left).replace(/(^|\s+)\S*$/, "")} …`.trimStart()
        : whole;
    left -= whole.length + 1;
    const [, before = "", fence = "", after = ""] = FENCE.exec(line) ?? [];
    if (open) {
      const closes = fence.startsWith(open) && /^ {0,3}$/.test(before) && !after.trim();
      lines.push(closes ? open : COMMAND.test(line) ? "…" : line);
      if (closes) open = "";
    } else if (!fence || (fence.startsWith("`") && after.includes("`"))) lines.push(inert(line));
    // Without its language, by which a host could draw something or offer it as a change. One in
    // a list or a quote ends with that, wherever its own end is, so it opens nothing here.
    else if (!before) lines.push((open = fence));
  }
  if (open) lines.push(open);
  return lines.join("\n");
}

/** One line of a model's words, such as a title. */
export const commentLine = (text: string, limit: number) => {
  const line = readable(text)
    .replace(/\s+/g, " ")
    .replace(/^[#>*\-\s]+/, "")
    .trim();
  return inert(line.length > limit ? line.slice(0, limit - 1).trimEnd() + "…" : line);
};

/** New text for the lines `from` to `to` of the new file. The line of its comment is one of them. */
export interface Replacement {
  from: number;
  to: number;
  text: string;
}

export interface FindingText {
  id: string;
  severity: FindingSeverity;
  title: string;
  problem: string;
  fix: string;
  path: string;
  line: number;
  replacement?: Replacement | null;
}

/** Whether a host can offer this text as a change to commit. */
export const canReplace = (text: string) =>
  text.length <= 3000 &&
  text.split("\n").length <= 60 &&
  !sensitive.test(text) &&
  !/[^\P{C}\t\n]/u.test(text) &&
  !text.split("\n").some((line) => COMMAND.test(line));

/** Both hosts turn such a block into a change that people can commit with one click. */
function suggestion(provider: "github" | "gitlab", line: number, { from, to, text }: Replacement) {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((ticks) => ticks.length));
  const fence = "`".repeat(longest + 1);
  // GitLab counts from the line of the comment. GitHub replaces the lines of the comment.
  const range = provider === "gitlab" ? `:-${line - from}+${to - line}` : "";
  return `${fence}suggestion${range}\n${text}${text && "\n"}${fence}`;
}

/** The comment on a line of the change. `unplaced`: the host took it for no line, so it says. */
export function findingNote(
  provider: "github" | "gitlab",
  finding: FindingText,
  { unplaced = false } = {},
): string {
  const { id, severity, title, problem, fix, path, line, replacement } = finding;
  return (
    markOf(id) +
    [
      `**${title}** · ${severity}`,
      unplaced && `In ${code(`${path}:${line}`)}`,
      problem,
      `**Fix:** ${fix}`,
      !unplaced && replacement && suggestion(provider, line, replacement),
    ]
      .filter(Boolean)
      .join("\n\n")
  );
}

interface Summary {
  sha: string;
  overview: string;
  open: {
    severity: FindingSeverity;
    title: string;
    path: string;
    line: number;
    url?: string | null;
  }[];
  /** Settled by the commits since the last review. */
  fixed: number;
  omitted: OmittedFile[];
  /** The host has more files than it sent. */
  partial: boolean;
}

const WHY: Record<OmittedFile["why"], string> = {
  kind: "generated or binary",
  size: "too large",
  protected: "may hold a credential",
};
const LISTED = 12;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function omittedText(omitted: Summary["omitted"]) {
  const groups = Object.entries(WHY).flatMap(([why, text]) => {
    const paths = omitted.filter((file) => file.why === why).map(({ path }) => code(path));
    const rest = paths.length - LISTED;
    return paths.length
      ? [
          `${paths.slice(0, LISTED).join(", ")}${rest > 0 ? ` and ${count(rest, "more file")}` : ""} (${text})`,
        ]
      : [];
  });
  return groups.length ? `Not reviewed: ${groups.join(", ")}.` : "";
}

/** The one comment that says where the review stands. Later reviews write over it. */
export function summaryNote({ sha, overview, open, fixed, omitted, partial }: Summary): string {
  const findings = open.map(({ severity, title, path, line, url }) => {
    const place = code(`${path}:${line}`);
    return `- **${severity}** · ${title} in ${url ? `[${place}](${url})` : place}`;
  });
  return (
    markOf("summary") +
    [
      "### Auto review",
      overview,
      findings.length
        ? `${count(findings.length, "open finding")}:\n\n${findings.join("\n")}`
        : "No open findings.",
      fixed > 0 && `${count(fixed, "finding")} fixed so far.`,
      omittedText(omitted),
      partial && "This change has more files than could be listed. The others were not reviewed.",
      `Reviewed at ${sha.slice(0, 8)}. New commits are reviewed as they come.` +
        (findings.length
          ? " Answer in a thread or resolve it, and the next review knows. A 👍 or 👎 on a comment says whether it helped."
          : ""),
    ]
      .filter(Boolean)
      .join("\n\n")
  );
}
