import { RotateCcwIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";

const at = "2026-12-21T12:00:00Z";
const message = { seq: 1, at, steer: false, automatic: false };

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 6,
  icon: RotateCcwIcon,
  title: "Chats finish larger edits and remember requests",
  summary: "Long edits now continue in smaller steps, and “try again” picks up what you asked.",
  points: [
    "Reading a lot of code or writing a long reply no longer stops an edit.",
    "A request that failed or was stopped stays in the conversation.",
    "Failed replies and commands now say what went wrong.",
  ],
  Demo: () => (
    <Timeline
      items={[
        { kind: "user", ...message, text: "Write tests for the parser" },
        { kind: "user", ...message, seq: 2, text: "Try again" },
        {
          kind: "message",
          seq: 3,
          at,
          role: "author",
          conversation: true,
          text: "Picking the parser tests back up. I added them in two parts.",
        },
      ]}
    />
  ),
};
