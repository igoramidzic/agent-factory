import type { ChangelogNote } from "@/changelog";
import { JiraLogo } from "@/components/jira-logo";
import { JiraExample } from "@/components/plugins";

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 3,
  icon: JiraLogo,
  title: "Connect Jira to chat",
  summary: "Mention @Jira to find your issues, catch up on comments and update tickets.",
  points: [
    "Choose Plugins in Settings to connect your Atlassian account or try the shared demo board where available.",
    "Type @Jira with your question. Review and confirm each change before it goes to Jira.",
  ],
  Demo: () => (
    <div className="grid gap-3 border bg-card p-3">
      <JiraExample />
      <p className="border-l-2 border-info pl-3 text-xs">
        You have one open issue, WEB-42, “Keep search filters after refresh.”
      </p>
    </div>
  ),
  action: { label: "Manage plugins", to: "/settings/plugins" },
};
