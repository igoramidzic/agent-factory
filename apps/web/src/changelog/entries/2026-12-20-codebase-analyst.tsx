import { NetworkIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";

function Demo() {
  const at = "2026-12-20T12:00:00Z";
  return (
    <Timeline
      items={[
        {
          kind: "user",
          seq: 1,
          at,
          text: "Which services use the delivery fee API?",
          steer: false,
          automatic: false,
        },
        {
          kind: "tool",
          seq: 2,
          at,
          role: "author",
          name: "ask_codebase_analyst",
          summary: "Ask Codebase Analyst",
          result: { failed: false, output: undefined },
        },
        {
          kind: "message",
          seq: 3,
          at,
          role: "author",
          conversation: true,
          text: "Codebase Analyst found two callers. **Checkout** requests a quote and **Orders** confirms the final fee.",
        },
      ]}
    />
  );
}

export const entry: ChangelogNote = {
  sequence: 10,
  kind: "new",
  icon: NetworkIcon,
  title: "Trace dependencies across repositories",
  summary: "Where enabled, chat can ask Codebase Analyst how services fit together.",
  points: [
    "Chat can use your existing company sign-in. If needed, choose Connect Codebase Analyst in Account.",
    "Ask which services call an API, in a project or without one.",
    "Look under “Worked for” to see when chat asked Codebase Analyst. Your working repository stays the same.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
