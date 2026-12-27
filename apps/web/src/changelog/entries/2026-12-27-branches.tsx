import { GitBranchIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: GitBranchIcon,
  title: "Start work from any branch",
  summary: "Pick a branch under the message box, and see which one a chat is on.",
  points: [
    "Search the branches of a repository. A new chat starts from the default one otherwise.",
    "With several repositories, one button lists them all, each with its own branch.",
    "Switch in a chat under way until it has changes there. Then it stays on its branch.",
  ],
  action: { label: "New chat", to: "/" },
};
