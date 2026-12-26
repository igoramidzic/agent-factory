/** The ticket a request names, and the title its first line gives a chat. */

import { planRequest } from "../plan-contract";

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

/** What a Conventional Commits header puts before its subject. */
const HEADER =
  /^(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^)]*\))?!?\s*:\s*/i;

/** Display titles are sentence case, independent of commit and PR subjects. */
export function taskTitle(text: string, ticket: string | null): string {
  const key = ticket?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // How it is to be worked on does not name it.
  for (const line of (planRequest(text) ?? text).split("\n")) {
    let subject = line
      .trim()
      .replace(/^#+\s+/, "")
      .replace(HEADER, "");
    if (key)
      subject = subject
        .replace(new RegExp(`^\\[?${key}\\]?\\s*[-:–]?\\s*`, "i"), "")
        .replace(new RegExp(`\\[${key}\\]|\\(${key}\\)|${key}`), "");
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
