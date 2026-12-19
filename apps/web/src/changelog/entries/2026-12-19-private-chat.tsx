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
          text: "Add an idempotency key and run the payment tests.",
          steer: false,
          automatic: false,
        },
        {
          kind: "execution",
          seq: 2,
          at,
          id: "demo",
          sha: "e5f9e423",
          phase: "completed",
          operation: { command: "pnpm test payments", cwd: ".", timeoutSeconds: 60 },
          output: "Payments · 2 tests passed",
          result: {
            exitCode: 0,
            warm: false,
            stdout: "Payments · 2 tests passed",
            stderr: "",
            truncated: false,
            durationMs: 1320,
            timing: {},
          },
        },
        {
          kind: "message",
          seq: 3,
          at,
          role: "author",
          conversation: true,
          text: "The private draft reuses one **idempotency key** across retries. Both payment tests passed.",
        },
      ]}
    />
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: MessageCircleIcon,
  title: "Keep private edits in chat",
  summary: "Ask about code, edit files and run checks in one private conversation.",
  points: [
    "Start a private chat to keep your edits without publishing them.",
    "Explore committed code without waiting for a box.",
    "Where editing is enabled, compare changes, restore an earlier revision or resume interrupted work.",
  ],
  Demo,
  action: { label: "Open tasks", to: "/tasks" },
};
