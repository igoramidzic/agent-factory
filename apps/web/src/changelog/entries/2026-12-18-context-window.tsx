import { ChartPieIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { ContextMeter } from "@/components/context-meter";

function Demo() {
  return (
    <div className="flex items-center gap-2 border bg-card p-2 text-xs">
      <span className="mr-auto">Writing code</span>
      <ContextMeter
        context={{
          role: "author",
          used: 31_000,
          limit: 200_000,
          instructions: 3200,
          messages: 1800,
          agent: 5200,
          tools: 20800,
          estimated: false,
          compacting: false,
        }}
      />
      <span className="font-mono">2m 15s</span>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 10,
  icon: ChartPieIcon,
  title: "See what fills an agent’s context",
  summary: "A ring beside the timer shows how much of the active agent’s context budget is in use.",
  points: [
    "Hover or tap the ring to see the token count and an estimated breakdown.",
    "When the agent summarizes earlier work to make room, the ring spins and the task explains the pause.",
  ],
  Demo,
};
