import { SquareIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ChatComposer } from "@/components/chat-composer";

function Demo() {
  const [value, setValue] = useState("");
  const [stopped, setStopped] = useState(false);
  return (
    <ChatComposer
      label="Practice message"
      placeholder="Try typing a message…"
      value={value}
      onChange={setValue}
      busy={false}
      resume={stopped}
      onStop={() => setStopped(true)}
      onSend={() => {
        setValue("");
        setStopped(false);
      }}
    />
  );
}

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 6,
  icon: SquareIcon,
  title: "Stop a task from the message box",
  summary: "When the message box is empty, the Send arrow becomes a Stop button.",
  points: [
    "Click the square to stop a queued or running task.",
    "Start typing to send instructions instead. Clear your draft to bring Stop back.",
  ],
  Demo,
};
