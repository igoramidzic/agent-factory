import { ListChecksIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 14,
  icon: ListChecksIcon,
  title: "One task for all a merge request needs",
  summary: "A suggested task can now fix a conflict, a failed check and comments together.",
  points: [
    "Everything the merge request needs is ticked. Untick what the task should leave.",
    "Pick the model for a new task beside the start button.",
  ],
  action: { label: "See your tasks", to: "/tasks" },
};
