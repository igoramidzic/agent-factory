import { BoxIcon, CpuIcon, FolderGit2Icon, GitBranchIcon, LayoutPanelLeftIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

const facts = [
  { icon: FolderGit2Icon, text: "shop/storefront" },
  { icon: GitBranchIcon, text: "fix-cart-total" },
  { icon: CpuIcon, text: "Opus · High" },
  { icon: BoxIcon, text: "2 containers" },
];

function Demo() {
  return (
    <div className="grid gap-2 border bg-card p-3 text-xs">
      <p className="font-semibold">Fix the cart total</p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-muted-foreground">
        {facts.map(({ icon: Icon, text }) => (
          <span key={text} className="flex items-center gap-1.5">
            <Icon aria-hidden="true" className="size-3.5 shrink-0" />
            {text}
          </span>
        ))}
      </div>
      <p className="border-l border-input pl-3 font-mono text-muted-foreground">
        <span className="font-medium text-foreground">bash</span> pnpm test
      </p>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 3,
  icon: LayoutPanelLeftIcon,
  title: "A calmer task page",
  summary: "Tool calls are simpler and task details are easier to scan.",
  points: [
    "Tool calls no longer show how long each took or flag routine failures.",
    "The details under a task's title each have an icon, so they read apart.",
  ],
  Demo,
};
