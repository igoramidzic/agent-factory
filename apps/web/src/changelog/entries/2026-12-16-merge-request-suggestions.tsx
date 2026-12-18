import { CheckIcon, GitMergeIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { SuggestionBadge } from "@/components/task-suggestions";
import { Button } from "@/components/ui/button";

const SUGGESTIONS = [
  { kind: "comment", title: "Add a timeout to the retry loop", done: "Addressing the feedback" },
  { kind: "conflict", title: "Export orders as CSV", done: "Resolving the conflict" },
  { kind: "security", title: "Upgrade the image parser", done: "Fixing the finding" },
] as const;

function Demo() {
  const [started, setStarted] = useState<readonly string[]>([]);
  return (
    <ul className="divide-y border border-foreground/30 bg-card shadow-sm">
      {SUGGESTIONS.map(({ kind, title, done }) => (
        <li key={kind} className="flex items-center gap-3 p-3">
          <div className="grid min-w-0 flex-1 justify-items-start gap-1 text-[0.8125rem]">
            <span className="max-w-full truncate font-medium">{title}</span>
            <SuggestionBadge kind={kind} />
          </div>
          {started.includes(kind) ? (
            <span
              role="status"
              className="flex items-center gap-1 text-[0.8125rem] text-positive motion-safe:animate-reveal"
            >
              <CheckIcon aria-hidden="true" className="size-4" /> {done}
            </span>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Try it: ${title}`}
              onClick={() => setStarted([...started, kind])}
            >
              Start task
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: GitMergeIcon,
  title: "Fix your merge requests in one press",
  summary: "Open GitLab merge requests that need attention now show up above your tasks.",
  points: [
    "Review comments, merge conflicts and failed security checks are all picked up.",
    "The agents work on the same branch, so there’s no second merge request to track.",
    "Turn on Automatic MR tasks to have them start without you.",
  ],
  Demo,
  action: { label: "See your suggestions", to: "/tasks" },
};
