import { BellIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { BrandMark } from "@/components/layout/brand-mark";
import { Button } from "@/components/ui/button";

const NOTES = [
  ["Task finished", "Export orders as CSV is ready to review."],
  ["Needs your answer", "Should old exports be kept?"],
] as const;

function Demo() {
  const [sent, setSent] = useState(0);
  const [title, body] = NOTES[sent % NOTES.length]!;
  return (
    <div className="grid justify-items-center gap-4">
      <div
        key={sent}
        role="status"
        className="flex w-full max-w-80 items-center gap-3 border border-foreground/30 bg-card p-3 shadow-md motion-safe:animate-enter"
      >
        <BrandMark />
        <div className="min-w-0 text-[0.8125rem]">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground">{body}</p>
        </div>
      </div>
      <Button variant="outline" size="sm" onClick={() => setSent(sent + 1)}>
        <BellIcon data-icon="inline-start" /> Show another
      </Button>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: BellIcon,
  title: "Know the moment a task needs you",
  summary: "Get a browser notification when a task finishes, fails or has a question for you.",
  points: [
    "Turn them on under Notifications in your account menu.",
    "Click one to go straight to the task.",
    "Tasks waiting on you are counted in the header and stand out in the list.",
  ],
  Demo,
};
