import { ListOrderedIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 13,
  icon: ListOrderedIcon,
  title: "Tasks sorted by what needs you",
  summary: "The Tasks page now puts questions for you first, then work under way and new results.",
  points: [
    "A task that asks a question moves up to Needs your answer as it happens.",
    "A finished task stays under New results until you open it, then joins Earlier.",
    "Suggestions from your merge requests sit between your results and the log.",
  ],
  action: { label: "See your tasks", to: "/tasks" },
};
