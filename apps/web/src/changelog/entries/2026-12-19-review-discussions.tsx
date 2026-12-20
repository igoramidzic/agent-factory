import { MessagesSquareIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { DiscussionControls } from "@/components/discussion-controls";

function Demo() {
  return (
    <div className="grid gap-2 text-xs">
      <p className="text-muted-foreground">Example discussion · Nothing will be sent</p>
      <p>Could you check the rounding on discounted invoices?</p>
      <DiscussionControls
        actor={{ actor: 1, login: "alex", canResolve: true, pending: [] }}
        thread={{ id: "example", notes: [], unresolved: true, version: "demo" }}
        pin={{
          project: 1,
          iid: 2,
          state: "opened",
          head: "abc",
          base: "def",
          start: "def",
          source: "rounding",
          target: "main",
          version: 1,
        }}
        refresh={() => {}}
        clear={() => {}}
        send={async (request) => ({
          requestId: request.requestId,
          thread: "example",
          status: "confirmed",
          action: request.action === "check" ? "reply" : request.action,
        })}
      />
    </div>
  );
}
export const entry: ChangelogNote = {
  sequence: 5,
  kind: "new",
  icon: MessagesSquareIcon,
  title: "Respond to GitLab reviews",
  summary: "Where enabled, reply as yourself, resolve a discussion or reopen it from Reviews.",
  points: [
    "Write your public reply beside the thread and review it before posting.",
    "Check delivery after a lost connection without sending twice.",
    "Select just the open discussions to address in your linked chat.",
  ],
  Demo,
  action: { label: "Open Reviews", to: "/reviews" },
};
