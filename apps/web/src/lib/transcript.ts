import type { TaskDto } from "@af/core/api-contract";
import type { TimelineItem } from "./activity";

const said = (who: string, text: string) => `**${who}:** ${text.trim()}`;

/**
 * A chat as Markdown, to paste somewhere else: its name, what was asked, and what was said
 * since. Tool calls, steps and logs are left out, since they only say how the answer was reached.
 */
export function chatMarkdown(
  task: Pick<TaskDto, "title" | "prompt" | "mine" | "requester">,
  items: TimelineItem[],
): string {
  const asker = task.mine ? "You" : (task.requester?.displayName ?? "Requester");
  const parts = [`# ${task.title}`, said(asker, task.prompt)];
  for (const item of items) {
    if (item.kind === "user" && !item.automatic) parts.push(said(asker, item.text));
    else if (item.kind === "message" && item.text.trim()) {
      parts.push(
        item.role === "author" || !item.role ? item.text.trim() : said("Reviewer", item.text),
      );
    } else if (item.kind === "question") parts.push(said("Question", item.question));
    else if (item.kind === "answer" && item.text) parts.push(said(asker, item.text));
    else if (item.kind === "pr" && item.url) parts.push(`Pull request: ${item.url}`);
    else if (item.kind === "branch") parts.push(`Branch: \`${item.branch}\``);
    else if (item.kind === "outcome" && item.text?.trim()) parts.push(item.text.trim());
  }
  return parts.join("\n\n") + "\n";
}
