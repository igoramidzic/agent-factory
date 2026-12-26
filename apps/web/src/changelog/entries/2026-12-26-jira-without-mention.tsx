import type { ChangelogNote } from "@/changelog";
import { JiraLogo } from "@/components/jira-logo";
import { ActivityLine } from "@/components/work-rows";

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 1,
  icon: JiraLogo,
  title: "Ask about Jira without @Jira",
  summary: "Once Jira is connected, the agent turns to it whenever your message calls for it.",
  points: [
    "Name a ticket, or ask what is assigned to you. Typing @Jira still works.",
    "If Jira is not connected yet, the agent tells you where to connect it.",
    "Changes in Jira still wait for your word.",
  ],
  Demo: () => (
    <div className="grid grid-cols-1 gap-2 border bg-card p-3 text-sm">
      <p className="ml-auto w-fit max-w-[90%] border bg-background px-3 py-2">
        Show me details for WEB-42
      </p>
      <ActivityLine icon={JiraLogo} label="Read Jira issue WEB-42" live={false} />
      <p>WEB-42, “Keep search filters after refresh”, is in progress.</p>
    </div>
  ),
  action: { label: "Manage plugins", to: "/settings/plugins" },
};
