import { UploadIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ShareAccess } from "@/components/share-chat";
import { SharedMessages } from "@/components/shared-messages";

const at = "2026-12-25T09:30:00.000Z";

function Demo() {
  const [on, setOn] = useState(false);
  return (
    <div className="grid grid-cols-1 gap-3 border bg-card p-3 text-sm">
      <ShareAccess shared={on} onChange={setOn} />
      {on && (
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
      )}
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: UploadIcon,
  title: "Share a chat with a link",
  summary: "Give anyone signed in a read-only copy of your chat, and turn it off when you like.",
  points: [
    "Select the share icon at the top of a chat, choose Public, then copy the link.",
    "Only your messages and the answers are shared. Files, changes and commands are left out.",
    "New messages stay private until you update the copy. Choosing Private stops the link for good.",
  ],
  Demo,
};
