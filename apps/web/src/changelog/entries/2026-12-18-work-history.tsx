import { HistoryIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";
import { buildTimeline } from "@/lib/activity";
import { practiceTask } from "@/lib/practice-task";

function Demo() {
  return <Timeline items={buildTimeline(practiceTask(0).events)} />;
}

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 6,
  icon: HistoryIcon,
  title: "Jump straight to the final reply",
  summary: "When a task finishes, its progress folds into a single line showing how long it took.",
  points: [
    "Follow the agents live while they work.",
    "Open “Worked for” to revisit setup, messages, tool calls and checks.",
  ],
  Demo,
  action: { label: "Open your tasks", to: "/tasks" },
};
