import { ListChecksIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { JobExcerpt } from "@/components/review-jobs";
import { Button } from "@/components/ui/button";

function Demo() {
  const [show, setShow] = useState(false);
  return (
    <div className="grid gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="grow">
          GitLab CI · Test prices · <span className="text-negative">failed</span>
        </span>
        <Button size="sm" variant="outline" aria-expanded={show} onClick={() => setShow(!show)}>
          {show ? "Hide excerpt" : "View excerpt"}
        </Button>
      </div>
      {show && (
        <JobExcerpt
          lines={[
            { number: 24, text: "$ npm test" },
            { number: 31, text: "AssertionError: expected 101 to equal 100" },
          ]}
        />
      )}
    </div>
  );
}

export const entry: ChangelogNote = {
  sequence: 6,
  kind: "new",
  title: "Investigate failed GitLab jobs",
  icon: ListChecksIcon,
  summary: "Where enabled, inspect a failed check and ask in chat what went wrong.",
  points: [
    "See which commit each pipeline tested and follow the next run after a push.",
    "Open selected log lines and ask for a diagnosis with line references.",
    "For a linked coding chat, request a fix and review it before publishing.",
  ],
  Demo,
  action: { label: "Open Reviews", to: "/reviews" },
};
