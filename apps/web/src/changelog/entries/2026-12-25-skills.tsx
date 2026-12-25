import { ScrollTextIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { MentionChip } from "@/components/mention-chip";

function Demo() {
  return (
    <div className="grid grid-cols-1 gap-3 text-sm">
      <div className="border bg-card p-1 text-xs">
        {[
          ["fix-tests", "Fix failing tests in a package"],
          ["release-notes", "Write release notes from the merged changes"],
        ].map(([name, description], index) => (
          <p
            key={name}
            className={"flex items-center gap-2.5 px-2.5 py-1.5 " + (index ? "" : "bg-accent")}
          >
            <ScrollTextIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">
              {name} <span className="ml-1 text-muted-foreground">{description}</span>
            </span>
          </p>
        ))}
      </div>
      <p className="border bg-card px-3 py-2">
        <MentionChip skill="fix-tests" /> in the billing package
      </p>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 6,
  icon: ScrollTextIcon,
  title: "Write your own skills",
  summary: "Save instructions you give often under a name, and call them up in any chat.",
  points: [
    "Create a skill in Settings > Skills with a name, what it is for and the instructions.",
    "Type / at the start of a message, pick the skill and add the details. Follow-ups keep using it.",
    "Only you can see your skills. They never let the agent publish or change a service on their own.",
  ],
  Demo,
  action: { label: "Open skills", to: "/settings/skills" },
};
