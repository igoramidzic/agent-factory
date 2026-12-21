import { MessageCircleIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { SideRequest } from "@/components/side-chat";
import { Button } from "@/components/ui/button";

function Demo() {
  const [result, setResult] = useState("");
  if (result)
    return (
      <div className="flex items-center justify-between gap-2">
        <span>{result}</span>
        <Button variant="outline" size="sm" onClick={() => setResult("")}>
          Try again
        </Button>
      </div>
    );
  return (
    <SideRequest
      text="Add a test for a second payment attempt."
      onDecline={() => setResult("Kept in this side chat")}
      onConfirm={() => setResult("Sent to the demo chat")}
    />
  );
}

export const entry: ChangelogNote = {
  sequence: 4,
  kind: "new",
  icon: MessageCircleIcon,
  title: "Ask questions in a side chat",
  summary: "Ask about the current task without interrupting it.",
  points: [
    "Open a new tab in the panel and choose Side chat. Each side chat has its own tab and starts with the main chat’s context.",
    "Choose a different model or thinking level for each side chat.",
    "Review a request before sending it to the main chat. Select From side chat there to reopen the discussion.",
  ],
  Demo,
  action: { label: "Open tasks", to: "/" },
};
