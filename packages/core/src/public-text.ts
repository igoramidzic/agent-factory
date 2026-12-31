/** What a code host makes of the words that the factory publishes there. */

const MENTION = /(^|[^\w])@[\w-]/m;
/** Code between backticks, paired as Markdown pairs them. */
const CODE = /(?<![`\\])(`+)(?!`)(.*?[^`])\1(?!`)/g;
/** A line of HTML can keep the host from reading Markdown. The factory's own mark does not. */
const HTML = /^\s*<(?!!-- publication [\w-]+ -->$)/m;

/** Whether the text notifies somebody, or would if there were an account of that name. */
export const mentions = (text: string) => MENTION.test(text);

/**
 * The same for Markdown, where nothing in code notifies anybody. That way a description can name a
 * package such as `@acme/money`. Where it is not certain what the host takes for code, none of it is.
 */
export function mentionsInMarkdown(text: string): boolean {
  const prose: string[] = [];
  let fence: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const marks = /^(`{3,}|~{3,})([^`]*)$/.exec(line);
    if (fence) {
      if (marks?.[1]!.startsWith(fence) && !marks[2]!.trim()) fence = undefined;
    } else if (marks) fence = marks[1];
    else prose.push(line.replace(CODE, "code"));
  }
  const left = prose.join("\n");
  const certain = !fence && !left.includes("`") && !HTML.test(text);
  return MENTION.test(certain ? left : text);
}
