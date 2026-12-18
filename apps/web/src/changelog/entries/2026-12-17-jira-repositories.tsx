import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { JiraLogo } from "@/components/jira-logo";
import { RepoPicker, type RepoChoice } from "@/components/repo-picker";

function Demo() {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [choice, setChoice] = useState<RepoChoice | null>(null);
  const choices = ["team/portal", "team/services/billing"]
    .filter((slug) => slug.includes(search.toLowerCase()))
    .map((slug) => ({ key: slug, slug, description: "" }));
  return (
    <div className="grid gap-2 border bg-card p-3">
      <p className="font-mono">@Codi-Integration implement this ticket</p>
      {choice && <p className="font-mono wrap-anywhere">Repo: gitlab:{choice.slug}</p>}
      <RepoPicker
        open={open}
        onOpenChange={setOpen}
        value={choice}
        onChange={setChoice}
        disabled={false}
        invalid={false}
        groups={choices.length ? [{ heading: "Sample projects", choices }] : []}
        search={search}
        onSearch={setSearch}
        loading={false}
        problem={null}
      />
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 6,
  icon: JiraLogo,
  title: "Search GitLab from a Jira ticket",
  summary: "Choose a project for a Jira command even if you’ve never used it for a task.",
  points: [
    "Mention @Codi-Integration and type “implement this ticket” to open the repository picker.",
    "Search by project name and check the path before sending. Sending the command can start a real task.",
  ],
  Demo,
  action: { label: "Open Jira demo", to: "/jira" },
};
