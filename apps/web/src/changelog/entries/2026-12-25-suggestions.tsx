import { ListChecksIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { SuggestionRow } from "@/components/project-suggestions";
import { Button } from "@/components/ui/button";

const examples = [
  {
    title: "Fix the failing checkout test",
    reason: "The test job fails since your last push: the total is no longer rounded.",
    number: 42,
    request: "Round totals at checkout",
  },
  {
    title: "Tell Sam why the timeout stays at 30 seconds",
    reason: "Sam asks for a shorter timeout, but slow banks need the full 30 seconds.",
    number: 38,
    request: "Retry declined cards",
  },
];

function Demo() {
  const [left, setLeft] = useState(examples);
  const [opened, setOpened] = useState<string>();
  const remove = (title: string) => setLeft((all) => all.filter((one) => one.title !== title));
  return (
    <div className="flex min-h-28 flex-col justify-center gap-2 border p-3">
      <ul aria-label="Example suggestions" className="grid min-w-0 grid-cols-1">
        {left.map(({ title, reason, number, request }) => (
          <SuggestionRow
            key={title}
            suggestion={{
              title,
              reason,
              repo: "website",
              request: {
                provider: "github",
                number,
                title: request,
                url: "https://example.com/website/pull/" + number,
              },
            }}
            named={false}
            onStart={() => {
              setOpened(title);
              remove(title);
            }}
            onDismiss={() => remove(title)}
          />
        ))}
      </ul>
      {opened && (
        <p role="status" className="pl-3 text-xs text-muted-foreground">
          In the app, this opens a chat: “{opened}”.
        </p>
      )}
      {!left.length && (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => {
            setLeft(examples);
            setOpened(undefined);
          }}
        >
          Show them again
        </Button>
      )}
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 5,
  icon: ListChecksIcon,
  title: "See what your open requests need",
  summary: "Pick a project under New chat to see which of your pull or merge requests need you.",
  points: [
    "Failing checks and review comments become suggestions. Approvals and small talk do not.",
    "Choose one to open a chat that fixes it on the same branch, once you confirm the push.",
    "When a comment needs only an answer, the chat explains why and drafts it. You decide whether to send it.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
