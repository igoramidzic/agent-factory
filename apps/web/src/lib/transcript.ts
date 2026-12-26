import { planMarkdown, type SuggestionSource, type TaskDetailDto } from "@af/core/api-contract";
import type { TimelineItem } from "./timeline";

const said = (who: string, text: string) => `**${who}:** ${text.trim()}`;

/** How the chat that started a sub-agent is named in that sub-agent's own chat. */
const MAIN_CHAT = "Main chat";

/** Stands for a message that was only files, which a copy leaves out. */
const FILES = "Sent files";

/** Where a comment or check is, for the line above it: `sam on format.ts:52`. */
export function sourceName(source: SuggestionSource): string {
  if (source.kind === "check") return `Failed check: ${source.name}`;
  const { author, file, line } = source;
  const at = file && file.slice(file.lastIndexOf("/") + 1) + (line ? ":" + line : "");
  return (author ?? "A deleted account") + (at ? " on " + at : " commented");
}

const quoted = (source: SuggestionSource) =>
  [
    source.url ? `[${sourceName(source)}](${source.url})` : sourceName(source),
    ...(source.kind === "comment" && source.body ? ["", ...source.body.split("\n")] : []),
  ]
    .map((line) => ("> " + line).trimEnd())
    .join("\n");

/**
 * A chat as Markdown, to paste somewhere else: its name, what was asked, and what was said
 * since. Tool calls, steps and logs are left out, since they only say how the answer was reached.
 * What another agent wrote is under that agent's name, never the person's.
 */
export function chatMarkdown(
  task: Pick<TaskDetailDto, "title" | "prompt" | "agent" | "suggestion">,
  items: TimelineItem[],
): string {
  // A sub-agent's first message is the brief its chat's agent wrote for it.
  const parts = [`# ${task.title}`, said(task.agent ? MAIN_CHAT : "You", task.prompt || FILES)];
  if (task.suggestion)
    parts.push(said("Suggestion", task.suggestion.reason), ...task.suggestion.sources.map(quoted));
  for (const item of items) {
    if (item.kind === "user" && !item.automatic)
      parts.push(said(item.fromParent ? MAIN_CHAT : "You", item.text || FILES));
    else if (item.kind === "agentMessage")
      parts.push(said(`${item.from.name} (sub-agent)`, item.text));
    else if (item.kind === "message" && item.completion?.plan)
      parts.push(planMarkdown(item.completion.plan));
    else if (item.kind === "message" && item.text.trim()) {
      parts.push(
        item.role === "author" || !item.role ? item.text.trim() : said("Reviewer", item.text),
      );
    } else if (item.kind === "question") parts.push(said("Question", item.question));
    else if (item.kind === "answer" && item.text) parts.push(said("You", item.text));
    else if (item.kind === "pr" && item.url) parts.push(`Pull request: ${item.url}`);
    else if (item.kind === "branch") parts.push(`Branch: \`${item.branch}\``);
    else if (item.kind === "outcome" && item.text?.trim()) parts.push(item.text.trim());
  }
  return parts.join("\n\n") + "\n";
}
