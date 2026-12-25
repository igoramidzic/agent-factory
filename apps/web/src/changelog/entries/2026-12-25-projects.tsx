import { ChevronDownIcon, FolderIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "cn";
import type { ChangelogNote } from "@/changelog";
import { Button } from "@/components/ui/button";

const projects = [
  {
    name: "Website redesign",
    chats: ["Rebuild the home page", "Why is search slow?"],
    repositories: "website, api",
    instructions: "Run the tests before you finish. Keep old links working.",
  },
  {
    name: "Team offsite",
    chats: ["Compare trains and flights"],
    repositories: "None",
    instructions: "Show options in a short table with prices.",
  },
];

function Demo() {
  const [open, setOpen] = useState("Website redesign");
  return (
    <ul className="divide-y border bg-card text-sm">
      {projects.map(({ name, chats, repositories, instructions }) => (
        <li key={name}>
          <Button
            variant="ghost"
            className="w-full justify-start"
            aria-expanded={open === name}
            onClick={() => setOpen(open === name ? "" : name)}
          >
            <FolderIcon className="text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-left">{name}</span>
            <ChevronDownIcon
              className={cn("text-muted-foreground", open !== name && "-rotate-90")}
            />
          </Button>
          {open === name && (
            <div className="grid grid-cols-1 gap-3 px-3 pt-1 pb-3">
              <ul className="grid gap-1 pl-5">
                {chats.map((chat) => (
                  <li key={chat}>{chat}</li>
                ))}
              </ul>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 border-t pt-3">
                <dt className="text-muted-foreground">Instructions</dt>
                <dd>{instructions}</dd>
                <dt className="text-muted-foreground">Repositories</dt>
                <dd>{repositories}</dd>
              </dl>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 3,
  icon: FolderIcon,
  title: "Projects keep related chats together",
  summary: "Give a project instructions and repositories, and each new chat starts with them.",
  points: [
    "Saved environments are now projects. They keep their chats, and their notes are now the project’s instructions.",
    "Only a name is required. Edit the instructions at any time, and every chat in the project follows them from its next message.",
    "The Projects page in the sidebar lists them all. Start a chat from there, or pick a project under the message box.",
  ],
  Demo,
  action: { label: "New project", to: "/?projects=new" },
};
