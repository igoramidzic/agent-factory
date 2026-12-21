import { FileIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ComposerForm } from "@/components/composer-dock";

function Demo() {
  const [value, setValue] = useState("Compare @cart");
  return (
    <ComposerForm
      name="Try file references"
      label="Example prompt"
      placeholder="Type @ and a file name"
      files={{ paths: ["src/cart.ts", "tests/cart.test.ts", "src/checkout.ts"] }}
      value={value}
      onChange={setValue}
      onSend={() => {}}
      footer={
        <span className="px-1 text-xs text-muted-foreground">Try typing @ and a file name</span>
      }
    />
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 4,
  icon: FileIcon,
  title: "Mention files in your prompt",
  summary: "Type @ followed by a file name to insert its path in your message.",
  points: [
    "Filter by file name or directory. Choose a match with Enter, Tab or a click.",
    "Keep typing after a file or press Backspace once to remove it. Use Cmd+Z or Ctrl+Z to undo.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
