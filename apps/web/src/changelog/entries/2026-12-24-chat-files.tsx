import { PaperclipIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { FileTray } from "@/components/chat-files";
import { Button } from "@/components/ui/button";

function Demo() {
  const [attached, setAttached] = useState(false);
  const name = "launch-notes.md";
  const text = "Launch checklist\n\n- Confirm the date\n- Preview the announcement";
  return (
    <div className="border bg-card p-2">
      {!attached ? (
        <Button type="button" variant="outline" onClick={() => setAttached(true)}>
          <PaperclipIcon /> Attach launch-notes.md
        </Button>
      ) : (
        <FileTray
          files={{
            entries: [
              {
                id: "example",
                file: new File([text], name),
                content: { kind: "text", name, text },
              },
            ],
            problem: undefined,
            dismiss: undefined,
            remove: () => setAttached(false),
          }}
        />
      )}
      <p className="p-2 text-sm">What’s left to do before launch?</p>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: PaperclipIcon,
  title: "Attach files to chat",
  summary: "Drop files anywhere in the chat, paste images or long text, or use the paperclip.",
  points: [
    "Select a file to preview what the model will see. Choose × to remove it before sending.",
    "Share text from PDFs, Word documents, code and data files. Images need a compatible model.",
    "Reopen previews above your sent message. The model gets the files for that turn only.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
