import { TextCursorInputIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { StatusBadge } from "@/components/status-badge";
import { TaskTitle } from "@/components/task-title";

function Demo() {
  return (
    <div className="grid gap-3 border bg-card p-3">
      <div className="flex items-center gap-2">
        <StatusBadge status="queued" />
        <TaskTitle title="Fix duplicate cart discounts" className="font-medium" />
      </div>
      <details className="text-muted-foreground">
        <summary className="cursor-pointer">Original request</summary>
        <p className="mt-2">The cart applies my discount twice when I reload. Can you fix it?</p>
      </details>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 5,
  icon: TextCursorInputIcon,
  title: "See task titles before work starts",
  summary: "When you send several requests in a row, you can tell them apart in the queue.",
  points: [
    "The title appears in your task list while the task is still pending.",
    "Open the task to see the same title and your full request.",
  ],
  Demo,
  action: { label: "Open your tasks", to: "/tasks" },
};
