import { PuzzleIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { GitlabIcon } from "@/components/gitlab-icon";
import { Button } from "@/components/ui/button";

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 3,
  icon: PuzzleIcon,
  title: "Connect GitLab as a plugin",
  summary: "Sign in with your company account, and add GitLab when you want to work with it.",
  points: [
    "Ask about your projects, change their code and open merge requests from chat.",
    "Look up merge requests with their discussions, approvals and pipelines.",
    "When a request needs GitLab, the agent offers to connect it and then goes on by itself.",
  ],
  Demo: () => (
    <div className="grid grid-cols-1 gap-2 border bg-card p-3 text-sm">
      <p className="ml-auto w-fit max-w-[90%] border bg-background px-3 py-2">
        How does the billing service round amounts?
      </p>
      <p>You can connect GitLab below, and I’ll look it up in the code.</p>
      <div className="flex gap-2 border p-3" aria-hidden="true">
        <Button size="sm" tabIndex={-1} className="pointer-events-none">
          <GitlabIcon /> Connect GitLab
        </Button>
        <Button size="sm" variant="secondary" tabIndex={-1} className="pointer-events-none">
          Not now
        </Button>
      </div>
    </div>
  ),
  action: { label: "Manage plugins", to: "/settings/plugins" },
};
