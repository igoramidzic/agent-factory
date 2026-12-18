import { FileDiffIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ChangesButton } from "@/components/changes-panel";

function ExampleTask({ title, file }: { title: string; file: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b p-3 last:border-0">
      <div className="flex items-center justify-between gap-2">
        <span>{title}</span>
        <ChangesButton
          open={open}
          counts={{ files: 1, additions: 2, deletions: 1 }}
          onClick={() => setOpen(!open)}
        />
      </div>
      {open && <p className="mt-2 bg-muted p-2 font-mono text-xs">{file}</p>}
    </div>
  );
}

function Demo() {
  return (
    <div className="border bg-card">
      <ExampleTask title="Fix the cart total" file="src/cart/total.ts" />
      <ExampleTask title="Update the receipt" file="src/receipt.ts" />
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 8,
  icon: FileDiffIcon,
  title: "Changes stays closed until you open it",
  summary: "Each task remembers whether you opened its Changes panel in this tab.",
  points: [
    "Changes opens faster on large edits and shows more lines as you scroll.",
    "Switch tasks and come back to find the panel just as you left it.",
  ],
  Demo,
  action: { label: "Open your tasks", to: "/tasks" },
};
