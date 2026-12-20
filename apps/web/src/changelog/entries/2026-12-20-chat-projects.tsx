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
          : "Ask a question without a repository."}
      </p>
    </div>
  );
}

export const entry: ChangelogNote = {
  sequence: 1,
  kind: "new",
  icon: FolderOpenIcon,
  title: "Start a chat with or without code",
  summary: "Choose repositories when you need them and organize your chats into projects.",
  points: [
    "Ask a question right away. Attach a repository later in the same chat.",
    "Edit in the first repository and compare code from up to four more.",
    "Create projects in the sidebar and move chats between them. Deleting a project keeps its chats.",
  ],
  Demo,
  action: { label: "New chat", to: "/tasks" },
};
