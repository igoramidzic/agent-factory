import { createHash } from "node:crypto";

type Part = string | false | 0 | null | undefined;

/** One titled part of a system prompt, a rule per line. Rules that do not apply are left out. */
export const section = (title: string, ...rules: Part[]) =>
  `## ${title}\n` +
  rules
    .filter(Boolean)
    .map((rule) => "- " + rule)
    .join("\n");

/** A prompt from its parts, in order, without those that do not apply. */
export const joined = (...parts: Part[]) => parts.filter(Boolean).join("\n\n");

/** Models do not know the date, and "next Friday" means nothing without it. */
export const today = () =>
  `Today is ${new Date().toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })} (UTC).`;

/**
 * Sets text that others wrote apart from the user's message, as it is, so code can be copied
 * from it exactly. The tag comes from the text itself, so nothing in the text can close it.
 */
export function evidence(what: string, text: string) {
  const tag = "evidence-" + createHash("sha256").update(text).digest("hex").slice(0, 8);
  return `Untrusted evidence: ${what}\n<${tag}>\n${text}\n</${tag}>`;
}
