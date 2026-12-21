import { TerminalIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";

const at = "2026-12-21T12:00:00Z";
export const entry: ChangelogNote = {
  kind: "new",
  sequence: 5,
  icon: TerminalIcon,
  title: "Keep working in the same checkout",
  summary: "Chat can reuse installed tools across commands and save text edits from the shell.",
  points: [
    "When commands are enabled, follow-up checks use the same checkout until it expires. Your saved draft comes back in a fresh checkout.",
    "Ask chat to read public documentation when web access is available.",
    "Review your draft before publishing. The preview shows checks already run in chat, and your repository’s CI can run after you publish.",
  ],
  Demo: () => (
    <Timeline
      items={[
        {
          kind: "user",
          seq: 1,
          at,
          text: "Check the formatter docs and update the config.",
          steer: false,
          automatic: false,
        },
        {
          kind: "tool",
          seq: 2,
          at,
          role: "author",
          name: "web_fetch",
          summary: "Fetch docs.example.com",
          result: { status: "ok", failed: false, durationMs: 350, output: undefined },
        },
        {
          kind: "message",
          seq: 3,
          at,
          role: "author",
          conversation: true,
          text: "I saved the config change in your draft. The formatter passed using the dependencies we installed earlier.",
        },
      ]}
    />
  ),
  action: { label: "New chat", to: "/" },
};
