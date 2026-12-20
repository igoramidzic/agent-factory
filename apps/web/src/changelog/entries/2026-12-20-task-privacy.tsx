import { LockKeyholeIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "fixed",
  sequence: 6,
  icon: LockKeyholeIcon,
  title: "Your task chats are private",
  summary: "Only you can open your chats, including conversations about background tasks.",
  points: [
    "Search and live updates include only your own tasks.",
    "Links to your chats work only when you sign in with the account that started them.",
  ],
};
