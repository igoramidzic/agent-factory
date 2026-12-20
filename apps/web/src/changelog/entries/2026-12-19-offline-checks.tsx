import { TimerIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";

function Demo() {
  return (
    <Timeline
      items={[
        {
          kind: "execution",
          id: "check",
          seq: 1,
          at: "2026-12-19T00:00:00Z",
          sha: "80e7abef00",
          operation: { command: "pnpm test", cwd: ".", timeoutSeconds: 300 },
          phase: "failed",
          output: "",
          result: {
            warm: false,
            exitCode: null,
            durationMs: null,
            failure: "setup",
            setupFailure: { reason: "package", dependency: "vitest" },
            stdout: "",
            stderr: "",
            truncated: false,
            timing: { restoreMs: 210, setupMs: 440 },
          },
        },
      ]}
    />
  );
}

export const entry: ChangelogNote = {
  sequence: 4,
  kind: "fixed",
  icon: TimerIcon,
  title: "Know when tests actually start",
  summary: "Private checks show setup time separately and explain when tests couldn’t start.",
  points: [
    "See the current setup step and its time limit while dependencies install.",
    "If the box is missing a dependency, your saved changes stay available. Retry once the image is ready.",
  ],
  Demo,
};
