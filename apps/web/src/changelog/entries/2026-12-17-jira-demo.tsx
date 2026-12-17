import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { JiraLogo } from "@/components/jira-logo";
import { Button } from "@/components/ui/button";

function Demo() {
  const [assigned, setAssigned] = useState(false);
  return (
    <div className="grid gap-3 border bg-card p-3 text-sm shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <JiraLogo size={18} />
          CODI-42 · {assigned ? "Assigned to you" : "Unassigned"}
        </span>
        <Button size="sm" variant="outline" onClick={() => setAssigned(!assigned)}>
          {assigned ? "Unassign" : "Assign to me"}
        </Button>
      </div>
      <strong>Remember the last workspace</strong>
      <div className="border-l-2 border-info pl-3">
        <p className="font-mono text-xs">@Codi-Integration implement this in PAY/portal</p>
        <p className="mt-1 text-muted-foreground">
          {assigned ? "Ready to start a box in PAY/portal." : "Only the assignee can start a box."}
        </p>
      </div>
      <small className="text-muted-foreground">
        Practice only. This example won’t start a task.
      </small>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: JiraLogo,
  title: "Start a Codi Box from a demo Jira ticket",
  summary: "Try a shared board with sample issues and ask Codi to work on a ticket you own.",
  points: [
    "On the demo board, filter by assignee or drag cards between columns. Open an issue and click its title or description to edit it.",
    "Assign an issue to yourself, then mention @Codi-Integration and name a repository in your comment or the description.",
    "A start command on the board queues real work. Follow the task and its merge request from Codi’s reply.",
  ],
  Demo,
  action: { label: "Open Jira demo", to: "/jira" },
};
