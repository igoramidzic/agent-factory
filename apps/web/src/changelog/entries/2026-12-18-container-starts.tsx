import { BoxIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 12,
  icon: BoxIcon,
  title: "One container start per queued task",
  summary: "A task can get its title while its container starts without launching another one.",
  points: [
    "The task keeps its place in the queue when its title changes.",
    "If a container never picks up the task, you’ll see a retry in the task history.",
  ],
  action: { label: "Open your tasks", to: "/tasks" },
};
