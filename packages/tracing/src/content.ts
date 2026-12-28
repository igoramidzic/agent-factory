/** What people, models and files said, made fit to leave the service. */

import { MASKED, sensitive } from "@af/core";

/** Characters that are kept of one text, and of all that a span took or gave. */
const LONGEST = 20_000;
const MOST = 400_000;
const PRIVATE_KEY =
  /-----BEGIN [\w ]*PRIVATE KEY-----(?:[\s\S]*?-----END [\w ]*PRIVATE KEY-----|[\s\S]*)/g;

function clip(text: string, most: number): string {
  if (text.length <= most) return text;
  const start = Math.floor(most * 0.7);
  const left = text.length - most;
  return `${text.slice(0, start)}\n[${left} characters left out]\n${text.slice(start - most)}`.replace(
    // A cut can leave half of a character.
    /\p{Cs}/gu,
    "\ufffd",
  );
}

/** Without lines that may hold a credential. */
function masked(text: string): string {
  const open = text.replace(PRIVATE_KEY, MASKED);
  if (!sensitive.test(open)) return open;
  const lines = open.split("\n").map((line) => (sensitive.test(line) ? MASKED : line));
  const kept = lines.join("\n");
  // Some are only seen across lines.
  return sensitive.test(kept) ? MASKED : kept;
}

/** The name of a field can be what tells that its value is a secret. */
const namesSecret = (name: string) => sensitive.test(`${name}: "12345678"`);

function walk(value: unknown): unknown {
  if (typeof value === "string") return clip(masked(value), LONGEST);
  if (Array.isArray(value)) return value.map(walk);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => [
      name,
      typeof entry === "string" && namesSecret(name) ? MASKED : walk(entry),
    ]),
  );
}

/** Null when there is nothing, and text when there is too much for a structure. */
export function presentable(value: unknown): unknown {
  const kept = walk(value) ?? null;
  const text = JSON.stringify(kept) ?? "null";
  return text.length > MOST ? clip(text, MOST) : kept;
}
