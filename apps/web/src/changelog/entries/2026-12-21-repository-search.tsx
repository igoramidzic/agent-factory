import { FolderSearchIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Timeline } from "@/components/timeline";

const at = "2026-12-21T12:00:00Z";

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 2,
  icon: FolderSearchIcon,
  title: "Read beyond your selected repositories",
  summary: "Ask about another repository you can access without leaving your chat.",
  points: [
    "Chat can search your catalog and connected accounts and inspect up to five additional repositories per turn.",
    "Your selected revisions stay pinned. Edits and commands stay in the working repository.",
  ],
  Demo: () => (
    <Timeline
      items={[
        {
          kind: "user",
          seq: 1,
          at,
          text: "Does checkout use the same email validation as shared-ui?",
          steer: false,
          automatic: false,
        },
        {
          kind: "tool",
          seq: 2,
          at,
          role: "author",
          name: "search_repositories",
          summary: "Find repositories",
          result: { status: "ok", failed: false, durationMs: 630, output: undefined },
        },
        {
          kind: "message",
          seq: 3,
          at,
          role: "author",
          conversation: true,
          text: "Both check the email format. **shared-ui** also trims spaces before checking.",
        },
      ]}
    />
  ),
  action: { label: "New chat", to: "/" },
};
