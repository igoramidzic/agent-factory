import { ArrowUpFromLineIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { PublicationChecks } from "@/components/publication";

function Demo() {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer">Review example checks</summary>
      <PublicationChecks
        evidence={{
          review: "passed",
          reviewer: "Independent reviewer",
          findings: [],
          checks: [{ command: "pnpm test", base: "passed", outcome: "passed" }],
        }}
      />
    </details>
  );
}
export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: ArrowUpFromLineIcon,
  title: "Publish a reviewed draft",
  summary: "Where enabled, review and publish a saved change from the same private chat.",
  points: [
    "Check the complete diff, destination and public text before you confirm.",
    "Return to the chat to check an interrupted push or finish opening the draft request.",
    "Keep editing privately from the published commit.",
  ],
  Demo,
  action: { label: "Open tasks", to: "/tasks" },
};
