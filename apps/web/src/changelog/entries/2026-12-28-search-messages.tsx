import { TextSearchIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 2,
  icon: TextSearchIcon,
  title: "Search what was said in your chats",
  summary: "Press ⌘K or Ctrl K to find a chat by any words in your messages or the answers.",
  points: [
    "See the words highlighted where they were found.",
    "Open the chat right at that message.",
    "Archived chats are found too, and come back when you open them.",
  ],
  action: { label: "Search your chats", to: "palette" },
};
