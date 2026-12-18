import { MessagesSquareIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 9,
  icon: MessagesSquareIcon,
  title: "Long tasks can recover automatically",
  summary: "When a summary hits its length limit, the agent can keep working without a restart.",
  points: [
    "The agent tries again with twice as much room for the summary.",
    "If that still falls short, it can continue with your instructions, recent tool results and notes from earlier work.",
  ],
};
