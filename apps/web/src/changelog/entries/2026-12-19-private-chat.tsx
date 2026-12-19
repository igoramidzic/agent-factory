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
          text: "Run the payment tests. How do we avoid charging twice?",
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
  title: "Ask about code and run checks in chat",
  summary: "Ask about code, run a test and discuss the result in one private conversation.",
  points: [
    "Choose Private chat in the task composer. Only you can see the conversation.",
    "Explore committed code without waiting for a box.",
    "Where enabled, ask to run checks. Expand a command to see its output or stop it while it runs.",
  ],
  Demo,
  action: { label: "Open tasks", to: "/tasks" },
};
