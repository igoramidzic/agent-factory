import { WaypointsIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";

const at = "2026-12-26T12:00:00Z";
const looked = { at, role: "author", result: { failed: false, output: undefined } } as const;

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 4,
  icon: WaypointsIcon,
  title: "See what a change affects, everywhere",
  summary: "Chat can know what is in all your repositories and who uses what.",
  points: [
    "Ask who calls an endpoint, listens to a topic, reads a table or still uses an old version of a library.",
    "Ask what a repository does and what depends on it. Chat then opens the files that matter and names them.",
    "It covers what you can read, as of last night, where your deployment keeps a codebase index.",
  ],
  Demo: () => (
    <Timeline
      items={[
        {
          kind: "user",
          seq: 1,
          at,
          text: "Who calls /limits/check, and what breaks if I add a required field?",
          steer: false,
          automatic: false,
        },
        {
          ...looked,
          kind: "tool",
          seq: 2,
          name: "find_references",
          summary: "Find references",
          detail: { query: "/limits/check" },
        },
        {
          ...looked,
          kind: "tool",
          seq: 3,
          name: "read_file",
          summary: "transfers · Read src/limits.ts",
          detail: { repository: "transfers", path: "src/limits.ts" },
        },
        {
          ...looked,
          kind: "tool",
          seq: 4,
          name: "read_file",
          summary: "checkout · Read src/limits/client.ts",
          detail: { repository: "checkout", path: "src/limits/client.ts" },
        },
        {
          kind: "message",
          seq: 5,
          at,
          role: "author",
          conversation: true,
          text: "Two services call it. **transfers** sends a fixed set of fields, so its calls would fail. **checkout** passes the whole form on and only needs the new field there.",
        },
      ]}
    />
  ),
  action: { label: "New chat", to: "/" },
};
