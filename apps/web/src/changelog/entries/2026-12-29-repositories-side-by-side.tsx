import { FoldersIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { WorkSteps } from "@/components/work-rows";
import type { CommandItem, ToolItem } from "@/lib/timeline";

const at = "2026-12-29T12:00:00Z";
const read: ToolItem = {
  kind: "tool",
  seq: 1,
  at,
  role: "author",
  name: "read_file",
  summary: "Read api/src/orders.ts",
  detail: { path: "api/src/orders.ts" },
  result: { failed: false, output: undefined },
};
const ran = (seq: number, command: string, stdout: string, more = {}): CommandItem => ({
  kind: "execution",
  seq,
  at,
  id: "demo-" + seq,
  sha: "e5f9e423",
  folder: "",
  phase: "completed",
  operation: { command, cwd: ".", timeoutSeconds: 60 },
  output: stdout,
  result: {
    exitCode: 0,
    warm: true,
    stdout,
    stderr: "",
    truncated: false,
    durationMs: 2140,
    timing: {},
  },
  ...more,
});

function Demo() {
  return (
    <WorkSteps
      rows={[
        read,
        ran(2, "", "", {
          folder: "website",
          edits: [{ path: "website/src/checkout.ts", action: "replace" }],
        }),
        ran(3, "npm --prefix api test && npm --prefix website test", "api · 4 passed"),
      ]}
    />
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: FoldersIcon,
  title: "All of a project’s repositories in one place",
  summary: "Chats now read, edit and test a project’s repositories together, side by side.",
  points: [
    "Ask for a change that spans repositories and have it tested as a whole before you publish.",
    "None is the default. Every repository has a folder of its own, and answers name files by it.",
    "Without push access the assistant still makes the change. Only publishing it has to wait.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
