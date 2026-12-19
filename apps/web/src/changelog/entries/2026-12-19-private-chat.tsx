import { MessageCircleIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";

function Demo() {
  const at = "2026-12-19T12:00:00Z";
  return (
    <Timeline
      items={[
        {
          kind: "user",
          seq: 1,
          at,
          text: "How do I avoid retrying a payment twice?",
          steer: false,
          automatic: false,
        },
        {
          kind: "message",
          seq: 2,
          at,
          role: "author",
          conversation: true,
          text: "Give each payment an **idempotency key**. Reuse that key on every retry of the same payment.",
        },
      ]}
    />
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: MessageCircleIcon,
  title: "Ask a question while boxes are busy",
  summary: "Where enabled, Private chat lets you talk through a problem without waiting for a box.",
  points: [
    "Choose Private chat in the task composer. Only you can see the conversation.",
    "Paste the context you want to discuss. Chat cannot read or change repository files.",
    "Return to the same chat to ask a follow-up.",
  ],
  Demo,
  action: { label: "Open tasks", to: "/tasks" },
};
