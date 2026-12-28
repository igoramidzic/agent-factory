import { LibraryIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 1,
  icon: LibraryIcon,
  title: "All your documents on one page",
  summary: "Artifacts in the sidebar has every report, page, table and diagram from your chats.",
  points: [
    "See each one as a card with a preview, or switch to a list.",
    "Search by title, file name or chat, or show only one type.",
    "Open one to read, copy or download it, also when its chat is archived.",
  ],
  action: { label: "Open artifacts", to: "/artifacts" },
};
