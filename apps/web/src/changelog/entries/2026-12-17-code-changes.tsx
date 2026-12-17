import { FileDiffIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ChangesButton, ChangesPanel } from "@/components/changes-panel";
import { countChanges } from "@/lib/changes";

const CHANGES = {
  branch: null,
  baseBranch: "main",
  baseSha: "4f2c9d1",
  files: [
    {
      path: "src/cart/total.ts",
      oldPath: null,
      status: "modified" as const,
      binary: false,
      additions: 1,
      deletions: 2,
      diff: "@@ -8,4 +8,3 @@\n   sum += line.price;\n-  sum -= discount;\n-  sum -= discount;\n+  sum -= discount;\n   return sum;",
    },
  ],
};

function Demo() {
  const [open, setOpen] = useState(false);
  return (
    <div className="overflow-hidden border border-foreground/30 bg-card shadow-sm">
      <div className="flex items-center justify-between gap-2 border-b p-3">
        <span>Fix the cart total</span>
        <ChangesButton
          open={open}
          counts={countChanges(CHANGES.files)}
          onClick={() => setOpen(!open)}
        />
      </div>
      {open ? (
        <div className="h-64 motion-safe:animate-in motion-safe:duration-300 motion-safe:slide-in-from-right-12">
          <ChangesPanel changes={CHANGES} full={false} onClose={() => setOpen(false)} />
        </div>
      ) : (
        <p className="p-3 text-muted-foreground">
          The discount is applied twice. I’ll move it into the total.
        </p>
      )}
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  icon: FileDiffIcon,
  title: "Watch the code change as it’s written",
  summary: "A panel slides in beside the task with every file the agent has changed.",
  points: [
    "It opens when the agent starts writing code. Show or hide it with Changes in the progress bar.",
    "When the task stops, the chat lists the files it edited. Select one to open its diff.",
    "Find a file in the explorer, or maximize the panel to read a longer diff.",
  ],
  Demo,
  action: { label: "Open your tasks", to: "/tasks" },
};
