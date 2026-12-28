import type { ChatMatch } from "@af/core";

const BEFORE = 40;
const AFTER = 160;

/** Markdown as one line of plain words. The ends keep their space, since more text follows. */
const plain = (markdown: string) =>
  markdown
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/\*\*|__|[`~]/g, "")
    .replace(/\s+/g, " ");

/** The first place where a message has the text, with a little of what stands around it. */
export function excerpt(message: string, search: string): Omit<ChatMatch, "seq"> {
  const pattern = new RegExp(search.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), "iu");
  const found = pattern.exec(message);
  // PostgreSQL can fold a letter that JavaScript does not. The start of the message will do.
  const at = found?.index ?? 0;
  const text = found?.[0] ?? "";
  const end = at + text.length;
  // Cut between words, unless there is nowhere to.
  const from = Math.max(0, at - BEFORE);
  const before = message.slice(from, at);
  const after = message.slice(end, end + AFTER);
  return {
    before: from > 0 ? "…" + plain(before.replace(/^\S*\s+/, "")) : plain(before).trimStart(),
    text: text.replace(/\s+/g, " "),
    after:
      end + AFTER < message.length
        ? plain(after.replace(/\s+\S*$/, "")) + "…"
        : plain(after).trimEnd(),
  };
}
