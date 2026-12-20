import type { ChatIntent } from "@af/core/api-contract";
import { ListChecksIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ChatModes } from "@/components/chat-turn";

function Demo() {
  const [value, setValue] = useState<ChatIntent>("plan");
  return (
    <div className="grid justify-items-start gap-2 text-xs">
      <ChatModes execute edit value={value} onChange={setValue} />
    </div>
  );
}

export const entry: ChangelogNote = {
  sequence: 7,
  kind: "new",
  icon: ListChecksIcon,
  title: "Plan changes in chat",
  summary: "Review a plan, refine it and choose when to start editing.",
  points: [
    "Ask and Plan can read code without running commands.",
    "Attach source lines, pasted errors or a screenshot on supported models.",
    "Where editing is enabled, choose Implement this plan to start a draft.",
  ],
  Demo,
  action: { label: "New chat", to: "/tasks" },
};
