import { TextCursorInputIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { TaskTitle } from "@/components/task-title";
import { Button } from "@/components/ui/button";

function Demo() {
  const [short, setShort] = useState(false);
  return (
    <div className="grid gap-2 border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">Queued</span>
        <Button size="xs" variant="outline" onClick={() => setShort(!short)}>
          {short ? "Show original" : "Shorten title"}
        </Button>
      </div>
      <TaskTitle
        title={
          short ? "Fix duplicate discounts" : "The cart applies my discount twice when I reload"
        }
        className="line-clamp-2 font-medium"
      />
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "fixed",
  icon: TextCursorInputIcon,
  title: "Task titles can update while queued",
  summary: "Your request can get a shorter title before the agent starts work.",
  points: [
    "The title updates in your task list and on the task page. Your original prompt stays intact.",
    "If a shorter title is unavailable, the task keeps the title from your prompt.",
  ],
  Demo,
  action: { label: "Open your tasks", to: "/tasks" },
};
