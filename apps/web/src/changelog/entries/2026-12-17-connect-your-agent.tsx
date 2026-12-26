import { CornerDownRightIcon, PlugIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { cn } from "@/lib/utils";

const ASKS = [
  {
    ask: "Fix the flaky checkout test in storefront",
    reply: "Started a task in practice/storefront. I’ll link the merge request when it’s ready.",
  },
  {
    ask: "What’s running right now?",
    reply: "Two tasks: the flaky checkout test in storefront and the export in orders.",
  },
];

function Demo() {
  const [picked, setPicked] = useState(0);
  return (
    <div className="border border-foreground/30 bg-card shadow-sm">
      <p className="border-b px-3 py-1.5 font-mono text-[0.75rem] text-muted-foreground">
        your agent
      </p>
      <div className="grid gap-3 p-3">
        <div className="grid gap-1.5">
          {ASKS.map(({ ask }, index) => (
            <button
              key={ask}
              type="button"
              aria-pressed={index === picked}
              onClick={() => setPicked(index)}
              className={cn(
                "cursor-pointer border px-2.5 py-1.5 text-left font-mono text-[0.8125rem] outline-none hover:border-foreground focus-visible:ring-1 focus-visible:ring-ring",
                index === picked && "border-foreground bg-muted",
              )}
            >
              <span aria-hidden="true">&gt; </span>
              {ask}
            </button>
          ))}
        </div>
        <p
          key={picked}
          aria-live="polite"
          className="flex min-h-10 gap-2 text-[0.8125rem] motion-safe:animate-enter"
        >
          <CornerDownRightIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {ASKS[picked]!.reply}
        </p>
      </div>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 3,
  icon: PlugIcon,
  title: "Start tasks from your own agent",
  summary: "Connect Antigravity or another MCP client and hand work over without leaving it.",
  points: [
    "Look for codi-boxes in your MCP client. Ask it to start a task or list running tasks.",
    "Name a GitLab project by its path. If you can access it, it’s connected for you.",
    "A task started this way says MCP beside its title.",
  ],
  Demo,
  action: { label: "Connect an agent", to: "connect" },
};
