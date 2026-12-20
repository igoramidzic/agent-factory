import { ListChecksIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  sequence: 7,
  kind: "new",
  icon: ListChecksIcon,
  title: "Plan changes in chat",
  summary: "Review a plan, refine it and choose when to start editing.",
  points: [
    "Ask for a plan and discuss the tradeoffs in the same chat.",
    "When you’re ready, ask for the changes in a draft.",
  ],
  action: { label: "New chat", to: "/tasks" },
};
