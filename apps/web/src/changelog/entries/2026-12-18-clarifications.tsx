import { CircleHelpIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";

function Demo() {
  const [part, setPart] = useState("");
  return (
    <div className="grid gap-2 border bg-card p-3 text-xs">
      <StatusBadge status={part ? "running" : "awaiting_input"} />
      <p>{part ? `Starting with the ${part}.` : "Which part should move to Rust first?"}</p>
      <div className="flex flex-wrap gap-2">
        {part ? (
          <Button size="sm" variant="outline" onClick={() => setPart("")}>
            Try again
          </Button>
        ) : (
          ["CLI", "worker"].map((label) => (
            <Button key={label} size="sm" variant="outline" onClick={() => setPart(label)}>
              {label}
            </Button>
          ))
        )}
      </div>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 7,
  icon: CircleHelpIcon,
  title: "Questions before the first edit",
  summary:
    "When the agent needs an answer before editing, the task pauses and shows “Needs input”.",
  points: [
    "Pick an option or write your own answer for each question. Go back to revise earlier answers before sending the last one.",
    "If the server adds a new question type, you can still open the task and reply.",
    "Use “Cancel task” to stop without replying, even on older tasks with unanswered questions.",
  ],
  Demo,
};
