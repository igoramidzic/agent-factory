import { GitBranchIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { Button } from "@/components/ui/button";

function Demo() {
  const [selected, select] = useState(false);
  return (
    <div className="grid gap-2 text-xs">
      <p>Where do we calculate delivery fees?</p>
      <p className="text-muted-foreground" aria-live="polite">
        {selected
          ? "Working in shop/api. Describe the change you want to make."
          : "The shop/api repository calculates them in shipping.ts."}
      </p>
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        onClick={() => select(!selected)}
      >
        <GitBranchIcon />
        {selected ? "Reset demo" : "Work in shop/api"}
      </Button>
    </div>
  );
}

export const entry: ChangelogNote = {
  sequence: 1,
  kind: "new",
  icon: GitBranchIcon,
  title: "Start chatting and pick a repository later",
  summary: "Ask about your code right away, then make changes in the same chat.",
  points: [
    "Start a chat right away. Boxes can search the repositories you can access and read code to answer questions.",
    "Choose a repository to change when you’re ready. It stays the same for the rest of that chat.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
