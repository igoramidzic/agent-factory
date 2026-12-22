import { GaugeIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";
import type { TimelineItem } from "@/lib/activity";

const at = "2026-12-22T12:00:00Z";
const reply = "reply";
const read = (seq: number, summary: string): TimelineItem => ({
  kind: "tool",
  seq,
  at,
  messageId: reply,
  role: "author",
  name: "read_file",
  summary,
  result: { status: "ok", failed: false, durationMs: 40, output: undefined },
});
const said = (seq: number, text: string): TimelineItem => ({
  kind: "message",
  seq,
  at,
  role: "author",
  conversation: true,
  text,
  note: reply,
});

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 1,
  icon: GaugeIcon,
  title: "Chats work faster and say what they are doing",
  summary: "Chats remember what they read, check less often and open the request when you ask.",
  points: [
    "A chat no longer reads the same files again after each command or edit.",
    "Ask for a pull or merge request in your message and the chat opens it when the work is done.",
    "The chat says what it is doing, with its reads and commands folded into one line each time.",
  ],
  Demo: () => (
    <Timeline
      items={[
        {
          kind: "user",
          seq: 1,
          at,
          steer: false,
          automatic: false,
          text: "Add a test for the parser, then open a merge request",
        },
        said(
          2,
          "The parser has no test for empty input, so I am reading how its tests are set up.",
        ),
        read(3, "src/parser.ts"),
        read(4, "test/parser.test.ts"),
        read(5, "package.json"),
        said(6, "The new test passes. I am opening the merge request."),
      ]}
    />
  ),
};
