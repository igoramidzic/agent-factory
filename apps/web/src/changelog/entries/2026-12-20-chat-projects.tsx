import { FolderOpenIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { Button } from "@/components/ui/button";

function Demo() {
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <div className="grid gap-2 text-xs">
      <div className="flex items-center gap-2">
        <FolderOpenIcon className="size-4" />
        Release planning
      </div>
      <div className="flex flex-wrap gap-1">
        {["website", "api", "docs"].map((name) => {
          const included = selected.includes(name);
          return (
            <Button
              key={name}
              size="sm"
              variant={included ? "secondary" : "outline"}
              aria-pressed={included}
              onClick={() =>
                setSelected(
                  included ? selected.filter((item) => item !== name) : [...selected, name],
                )
              }
            >
              <GitBranchIcon />
              {name}
            </Button>
          );
        })}
      </div>
      <p className="text-muted-foreground" aria-live="polite">
        {selected.length
          ? "Work in " +
            selected[0] +
            (selected.length > 1 ? " · Read " + selected.slice(1).join(", ") : "")
          : "Select repositories for this environment."}
      </p>
    </div>
  );
}

export const entry: ChangelogNote = {
  sequence: 1,
  kind: "new",
  icon: FolderOpenIcon,
  title: "Work across repositories in chat",
  summary: "Group repositories in an environment to compare their code in one chat.",
  points: [
    "Choose an environment before your first message.",
    "Edit in the first repository and compare code from up to four more.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
