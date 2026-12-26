import { shortId } from "@af/client";
import type { TaskDetailDto } from "@af/core";

/** How to continue a chat once it has stopped, unless it is only kept to be read. */
export function followUpHint(task: Pick<TaskDetailDto, "id" | "historyOnly">): string {
  if (task.historyOnly) return "This task is from before chats, so it takes no more messages.";
  const id = shortId(task.id);
  return `Ask for changes with: af send ${id} "<message>"   or keep chatting: af resume ${id}`;
}
