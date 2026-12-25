import { Share2Icon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { SharedMessages } from "@/components/shared-messages";
import { Switch } from "@/components/ui/switch";

const at = "2026-12-25T09:30:00.000Z";

function Demo() {
  const [on, setOn] = useState(false);
  return (
    <div className="grid grid-cols-1 gap-3 border bg-card p-3 text-sm">
      <div className="flex items-center justify-between gap-6">
        <label htmlFor="share-demo" className="font-medium">
          Anyone signed in with the link can view
        </label>
        <Switch id="share-demo" checked={on} onCheckedChange={setOn} />
      </div>
      {on ? (
        <div className="border bg-background px-3 pb-3">
          <SharedMessages
            sharedBy="Sam"
            messages={[
              { seq: 1, at, role: "requester", text: "Why do some orders ship twice?" },
              {
                seq: 2,
                at,
                role: "assistant",
                text: "A retry after a timeout sends the order again. An **order key** on each request would stop it.",
              },
            ]}
          />
        </div>
      ) : (
        <p className="text-muted-foreground">Only you can see this chat.</p>
      )}
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: Share2Icon,
  title: "Share a chat with a link",
  summary: "Give anyone signed in a read-only copy of your chat, and turn it off when you like.",
  points: [
    "Select Share at the top of a chat, check the preview, then turn the link on and copy it.",
    "Only your messages and the answers are shared. Files, changes and commands are left out.",
    "New messages stay private until you update the copy. Turning the link off stops it for good.",
  ],
  Demo,
};
