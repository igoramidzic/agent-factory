import { BoxesIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { Button } from "@/components/ui/button";

function Demo() {
  const [target, setTarget] = useState("store");
  return (
    <div className="grid gap-2 text-xs">
      <div className="flex items-center gap-2">
        <BoxesIcon className="size-4" /> Checkout · Node.js
      </div>
      <div className="flex flex-wrap gap-1">
        {["store", "api", "docs"].map((name) => (
          <Button
            key={name}
            size="sm"
            variant={target === name ? "default" : "outline"}
            aria-pressed={target === name}
            onClick={() => setTarget(name)}
          >
            <GitBranchIcon />
            {name}
          </Button>
        ))}
      </div>
      <p className="text-muted-foreground" aria-live="polite">
        Work in {target}. Read the other repositories for context.
      </p>
    </div>
  );
}

export const entry: ChangelogNote = {
  sequence: 5,
  kind: "new",
  icon: BoxesIcon,
  title: "Reuse a saved environment",
  summary:
    "Pick a group of repositories and a preferred toolchain once, then reuse them in new chats.",
  points: [
    "Choose up to five repositories. Review setup suggestions, network access and pinned commits.",
    "Select additional edit targets to open linked chats, each with its own review.",
    "Find chats under their environment in the sidebar. Older chats and setup conversations stay in Other chats.",
  ],
  Demo,
  action: { label: "Environments", to: "/tasks?environments=1" },
};
