import { GitBranchIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 8,
  icon: GitBranchIcon,
  title: "Tasks start with stricter git settings",
  summary:
    "Tasks no longer fail at the start on machines that only open bare repositories by name.",
  points: [
    "A worker whose git has `safe.bareRepository` set to `explicit` stopped every task with “Creating the mirror failed”.",
    "Plain git repositories now work there without changing the machine's git configuration.",
    "A repository left half set up by one of those failures is repaired by the next task.",
  ],
};
