import { GitPullRequestCreateArrowIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { PublicationChecks } from "@/components/publication";

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 1,
  icon: GitPullRequestCreateArrowIcon,
  title: "Faster draft pull and merge requests",
  summary: "GitHub and GitLab previews reuse checks from the saved draft and leave the rest to CI.",
  points: [
    "Choose Create PR or Create MR to continue in chat. Use Stop to cancel.",
    "Review the check results, patch and public text before confirming the push.",
    "GitLab workspaces can now save edits without shell access. In those chats, tests wait for repository CI.",
  ],
  Demo: () => (
    <div className="text-xs">
      <PublicationChecks
        evidence={{
          chatChecks: [{ command: "pnpm test parser.test.ts", cwd: ".", exitCode: 0 }],
          checks: [],
          review: "skipped",
          reviewer: "",
          findings: [],
        }}
      />
    </div>
  ),
};
