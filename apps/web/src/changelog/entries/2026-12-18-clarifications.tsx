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
  sequence: 4,
  icon: CircleHelpIcon,
  title: "Questions before the first edit",
  summary:
    "When the agent needs an answer before editing, the task pauses and shows “Needs input”.",
  points: [
    "Pick an option or write a reply to continue the task.",
    "Older tasks that ended with hidden questions now show them above the follow-up box.",
  ],
  Demo,
};
