import { HistoryIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";
import type { TimelineItem } from "@/lib/timeline";

const at = (second: number) => new Date(second * 1000).toISOString();
const tool = (seq: number, name: string, summary: string): TimelineItem => ({
  kind: "tool",
  seq,
  at: at(seq * 9),
  messageId: "demo",
  role: "author",
  name,
  summary,
  result: { failed: false, output: undefined },
});
const text = "Pressing Escape clears the search field and keeps the cursor in it.";
const items: TimelineItem[] = [
  tool(1, "search_files", "SearchField"),
  tool(2, "read_file", "src/components/search-field.tsx"),
  {
    kind: "message",
    seq: 3,
    at: at(152),
    role: "author",
    conversation: true,
    text,
    completion: { id: "demo", seq: 3, at: at(152), totalMs: 152_000, citations: [] },
  },
];

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 6,
  icon: HistoryIcon,
  title: "Jump straight to the final reply",
  summary: "When a task finishes, its progress folds into a single line showing how long it took.",
  points: [
    "Follow the agents live while they work.",
    "Open “Worked for” to revisit setup, messages, tool calls and checks.",
  ],
  Demo: () => <Timeline items={items} />,
  action: { label: "Open your tasks", to: "/" },
};
