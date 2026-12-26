import { BrainIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ActivityLine } from "@/components/work-rows";
import { Button } from "@/components/ui/button";

function Demo() {
  const [memories, setMemories] = useState([
    "Works on the payments team",
    "Prefers short answers with the command first",
  ]);
  return (
    <div className="grid grid-cols-1 gap-3 text-sm">
      <div className="grid grid-cols-1 gap-2 border bg-card p-3">
        <p className="ml-auto w-fit max-w-[90%] border bg-background px-3 py-2">
          I’m on the payments team. Keep answers short, with the command first.
        </p>
        <ActivityLine icon={BrainIcon} label="Memory updated" live={false} />
      </div>
      <div className="border bg-card px-3">
        <p className="border-b py-2 font-medium">Saved memories</p>
        {memories.length ? (
          <ul className="divide-y">
            {memories.map((memory) => (
              <li key={memory} className="flex items-center gap-3 py-2">
                <span className="flex-1">{memory}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label={"Delete memory: " + memory}
                  onClick={() => setMemories((list) => list.filter((entry) => entry !== memory))}
                >
                  <Trash2Icon />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-muted-foreground">Nothing saved yet.</p>
        )}
      </div>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: BrainIcon,
  title: "Chats remember you",
  summary: "What you tell one chat about yourself and how you work carries over to all the others.",
  points: [
    "Say “remember that…”, or just mention it. The chat says when memory was updated and what it saved.",
    "In Settings > Memory you can edit the list, or tell the agent what to remember, change or forget.",
    "Only you can see your memories. Delete any of them, or turn memory off.",
  ],
  Demo,
  action: { label: "Open memory", to: "/settings/memory" },
};
