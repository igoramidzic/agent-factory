import { ArrowUpFromLineIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { PublicationChecks } from "@/components/publication";

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 9,
  icon: ArrowUpFromLineIcon,
  title: "Follow publication checks in chat",
  summary: "See which check is running, how long it’s taken and what blocked publication.",
  points: [
    "Start checks from the suggestion under an answer or choose Not now.",
    "Review the public text and changes before confirming a push.",
  ],
  Demo: () => (
    <div className="text-xs">
      <PublicationChecks
        evidence={{
          review: "skipped",
          reviewer: "Independent reviewer",
          findings: [],
          checks: [
            { command: "pnpm lint", base: "passed", outcome: "passed" },
            { command: "pnpm test", base: "passed", outcome: "regression" },
          ],
        }}
      />
    </div>
  ),
};
