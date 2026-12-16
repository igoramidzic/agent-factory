/**
 * Names the factory gives what it publishes: the branch, the commit message and
 * the pull request title, in Conventional Commits form, with the ticket the
 * requester named.
 *
 *   branch   <prefix><TICKET>-<subject slug>    codi-boxes/AIC-1234-add-retry-to-uploads
 *            <prefix><subject slug>             codi-boxes/add-retry-to-uploads
 *   header   <type>(<scope>): <TICKET> - <subject>
 *            feat(api): AIC-1234 - add retry to uploads
 */

export const COMMIT_TYPES = [
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
] as const;
export type CommitType = (typeof COMMIT_TYPES)[number];

/** Jira-style keys that are names of standards, not tickets. */
const NOT_TICKETS = new Set([
  "AES",
  "CVE",
  "CWE",
  "ECMA",
  "ES",
  "GPL",
  "HTTP",
  "ISO",
  "LGPL",
  "MD",
  "PEP",
  "RFC",
  "SHA",
  "TLS",
  "UTF",
  "X",
]);

/** Default: a Jira key such as AIC-1234. */
export const DEFAULT_TICKET_PATTERN = "\\b[A-Z][A-Z0-9]{1,9}-[1-9]\\d{0,6}\\b";

/**
 * The first ticket key in the texts, in order, or null. `pattern` is a regular
 * expression source; its whole match is the key.
 */
export function findTicket(
  texts: readonly string[],
  pattern: string = DEFAULT_TICKET_PATTERN,
): string | null {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, "g");
  } catch {
    regex = new RegExp(DEFAULT_TICKET_PATTERN, "g");
  }
  for (const text of texts) {
    for (const match of text.matchAll(regex)) {
      const key = match[0];
      const project = key.split("-")[0] ?? "";
      if (!NOT_TICKETS.has(project.toUpperCase())) return key;
    }
  }
  return null;
}

const HEADER_PATTERN = new RegExp(
  `^\\s*(${COMMIT_TYPES.join("|")})(?:\\(([^)]*)\\))?(!)?\\s*:\\s*(.*)$`,
  "i",
);

/**
 * What an agent gave as a title, taken apart: a model sometimes writes the whole
 * header ("feat(api): AIC-1 - add x") where only the subject was asked for.
 */
export function parseTitle(
  title: string,
  ticket: string | null = null,
): { type: CommitType | null; scope: string | null; subject: string } {
  let subject = title.trim();
  let type: CommitType | null = null;
  let scope: string | null = null;
  const header = HEADER_PATTERN.exec(subject);
  if (header) {
    type = (header[1] ?? "").toLowerCase() as CommitType;
    scope = header[2]?.trim() || null;
    subject = header[4] ?? "";
  }
  if (ticket) {
    const escaped = ticket.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    subject = subject.replace(new RegExp(`^\\[?${escaped}\\]?\\s*[-:–]?\\s*`, "i"), "");
  }
  return { type, scope, subject: subject.trim() };
}

/** Display titles are sentence case, independent of commit and PR subjects. */
export function taskTitle(text: string, ticket: string | null): string {
  for (const line of text.split("\n")) {
    let { subject } = parseTitle(line.trim().replace(/^#+\s+/, ""), ticket);
    if (ticket)
      subject = subject.replace(`[${ticket}]`, "").replace(`(${ticket})`, "").replace(ticket, "");
    subject = subject
      .trim()
      .replace(/^please\s+|[.?!]+$/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!subject) continue;
    const name = subject.charAt(0).toUpperCase() + subject.slice(1);
    const title = ticket ? `${ticket} - ${name}` : name;
    return title.length <= 120 ? title : `${title.slice(0, 119).trimEnd()}…`;
  }
  return "";
}

export function isCommitType(value: unknown): value is CommitType {
  return typeof value === "string" && (COMMIT_TYPES as readonly string[]).includes(value);
}

/** Lower-case start, no trailing period: the usual commitlint subject rules. */
function cleanSubject(subject: string): string {
  const trimmed = subject.trim().replace(/[.\s]+$/, "");
  // "Add x" -> "add x", but "README" or "API" stay as they are.
  return /^[A-Z][a-z]/.test(trimmed) ? `${trimmed[0]!.toLowerCase()}${trimmed.slice(1)}` : trimmed;
}

/** At most 100 characters, the commitlint default for a header. */
const MAX_HEADER = 100;

export function conventionalHeader(input: {
  type: CommitType;
  scope: string | null;
  subject: string;
  ticket: string | null;
}): string {
  const scope = input.scope?.trim().replace(/[^\w./-]+/g, "-") ?? "";
  const prefix = `${input.type}${scope ? `(${scope})` : ""}: ${input.ticket ? `${input.ticket} - ` : ""}`;
  let subject = cleanSubject(input.subject) || "update";
  if (prefix.length + subject.length > MAX_HEADER) {
    subject = `${subject.slice(0, MAX_HEADER - prefix.length - 1).trimEnd()}…`;
  }
  return `${prefix}${subject}`;
}

/** The commit message: header, the author's summary, and footers. */
export function commitMessage(input: {
  header: string;
  body: string;
  ticket: string | null;
  trailers: Record<string, string>;
}): string {
  const footers = [
    ...(input.ticket ? [`Refs: ${input.ticket}`] : []),
    ...Object.entries(input.trailers).map(([key, value]) => `${key}: ${value}`),
  ];
  return [input.header, "", input.body.trim(), "", ...footers]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

/** A branch name: the prefix, the ticket when there is one, and the subject. */
export function branchName(
  prefix: string,
  input: { ticket: string | null; subject: string; taskId: string },
): string {
  const slug = input.subject
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  const name = [input.ticket, slug].filter(Boolean).join("-");
  return `${prefix}${name || input.taskId.slice(0, 8)}`;
}
