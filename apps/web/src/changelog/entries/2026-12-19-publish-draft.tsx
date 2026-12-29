import { ArrowUpFromLineIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { PublicationChecks } from "@/components/publish-dialog";

function Demo() {
  return (
    <div className="text-xs">
      <PublicationChecks
        checks={[{ command: "pnpm test parser.test.ts", cwd: ".", exitCode: 0 }]}
      />
    </div>
  );
}
export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: ArrowUpFromLineIcon,
  title: "Publish from the same chat",
  summary: "Where enabled, turn a saved change into a branch, pull request or merge request.",
  points: [
    "Look through Changes, then choose Create PR or Create MR. The agent writes the title and description.",
    "The checks that ran in chat are listed with it. Your repository’s CI checks what was pushed.",
    "Return to the chat to finish an interrupted push, or keep editing from the published commit.",
  ],
  Demo,
  action: { label: "Open tasks", to: "/" },
};
