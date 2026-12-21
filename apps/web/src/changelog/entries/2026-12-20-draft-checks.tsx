import { ListChecksIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 8,
  icon: ListChecksIcon,
  title: "Checks after a late edit",
  summary: "Long chats can now run tests after an edit made late in a response.",
  points: [
    "The agent has extra steps to review the changes, run checks and report the results.",
    "If it reaches the limit, the agent gets a final chance to explain which checks it skipped.",
  ],
};
