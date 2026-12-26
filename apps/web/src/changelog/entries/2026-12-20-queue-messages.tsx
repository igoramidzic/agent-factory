import { ListPlusIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { QueueButton } from "@/components/composer-action";
import { ComposerForm } from "@/components/composer-dock";
import { MessageQueue, QueueEditor, type QueueEntry } from "@/components/message-queue";

function Demo() {
  const [editing, setEditing] = useState<QueueEntry>();
  const [messages, setMessages] = useState([{ seq: 1, text: "Add a test for empty input." }]);
  const [value, onChange] = useState("Update the examples.");
  const [sent, setSent] = useState("");
  function queue() {
    if (!value.trim()) return;
    setMessages([...messages, { seq: (messages.at(-1)?.seq ?? 0) + 1, text: value }]);
    onChange("");
  }
  if (editing)
    return (
      <QueueEditor
        demo
        message={editing}
        messages={messages}
        onCancel={() => setEditing(undefined)}
        onAction={(input) => {
          if (input.action !== "edit") return;
          setMessages(messages.map((m) => (m.seq === input.seq ? { ...m, text: input.text } : m)));
          setEditing(undefined);
        }}
      />
    );
  return (
    <div>
      <ComposerForm
        name="Try queueing"
        label="Demo message"
        placeholder="Try a message…"
        value={value}
        onChange={onChange}
        onQueue={queue}
        onSend={() => {
          setSent(value);
          onChange("");
        }}
        setup={
          messages.length > 0 && (
            <MessageQueue
              messages={messages}
              onEdit={setEditing}
              onAction={({ seq, action }) => {
                if (action === "steer") setSent(messages.find((m) => m.seq === seq)!.text);
                setMessages(messages.filter((m) => m.seq !== seq));
              }}
            />
          )
        }
        footer={
          <div className="ml-auto">
            <QueueButton disabled={!value.trim()} onQueue={queue} />
          </div>
        }
      />
      {sent && <p className="mt-1 break-words text-xs">Sent now · {sent}</p>}
    </div>
  );
}

export const entry: ChangelogNote = {
  sequence: 2,
  kind: "new",
  icon: ListPlusIcon,
  title: "Queue messages while the agent works",
  summary: "Steer the current response or save several messages for one follow-up.",
  points: [
    "Press Enter to steer the agent at its next step.",
    "Press ⌘ Enter or Ctrl Enter to queue a message. The agent gets the whole list in order after it finishes.",
    "Choose … → Edit message, then press Enter or ⌘ Enter to save it in the same spot.",
  ],
  Demo,
};
