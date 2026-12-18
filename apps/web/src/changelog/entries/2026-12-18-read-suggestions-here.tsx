import { PanelRightOpenIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { Markdown } from "@/components/markdown";
import { SuggestionBadge } from "@/components/task-suggestions";

const COMMENT =
  "**Issue**: the retry loop never gives up.\n\nCap it at three attempts and log the last error, as `sendReceipt()` already does.";

function Demo() {
  const [open, setOpen] = useState(false);
  return (
    <div className="border border-foreground/30 bg-card text-[0.8125rem] shadow-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Try it: read the comment on Add a timeout to the retry loop"
        className="grid w-full cursor-pointer justify-items-start gap-1.5 p-3 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => setOpen(!open)}
      >
        <span className="max-w-full truncate font-medium">Add a timeout to the retry loop</span>
        <span className="flex max-w-full min-w-0 items-center gap-2">
          <SuggestionBadge kind="comment" />
          <span className="truncate text-muted-foreground">
            @sam Issue: the retry loop never gives up…
          </span>
        </span>
      </button>
      {open && (
        <div className="grid gap-1.5 border-t p-3 motion-safe:animate-reveal">
          <span className="font-mono text-muted-foreground">src/retry.ts:18</span>
          <Markdown text={COMMENT} />
        </div>
      )}
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 11,
  icon: PanelRightOpenIcon,
  title: "Read review comments without leaving",
  summary:
    "Press a suggestion to read its merge request’s comments in full, right beside your tasks.",
  points: [
    "Each merge request is one row: open it to read what it needs and start a task.",
    "Dismissing a suggestion now opens the next one without leaving the page blank.",
    "Everyone else’s tasks are a press away, under Team.",
  ],
  Demo,
  action: { label: "See your suggestions", to: "/tasks" },
};
