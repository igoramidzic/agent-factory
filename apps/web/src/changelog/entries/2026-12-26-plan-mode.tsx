import { ListChecksIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { PlanApproval } from "@/components/plan";
import { Button } from "@/components/ui/button";

const answers = {
  accept: "In the app, the agent now starts on the plan.",
  reject: "In the app, the agent leaves it and waits for your next message.",
  revise: "In the app, the agent now changes the plan and shows it again.",
};

function Demo() {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<keyof typeof answers>();
  const revise = () => {
    if (text.trim()) setAnswer("revise");
  };
  if (answer)
    return (
      <div className="flex min-h-28 flex-col items-start justify-center gap-2 border p-3">
        <p role="status" className="text-sm text-muted-foreground">
          {answers[answer]}
        </p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setText("");
            setAnswer(undefined);
          }}
        >
          Show it again
        </Button>
      </div>
    );
  return (
    <PlanApproval
      plan={{ title: "Keep search filters after a refresh", text: "" }}
      onAccept={() => setAnswer("accept")}
      onReject={() => setAnswer("reject")}
      canRevise={!!text.trim()}
      revision={{ value: text, onChange: setText, onSend: revise }}
    />
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 3,
  icon: ListChecksIcon,
  title: "Plan before anything changes",
  summary: "Type /plan and what you want. The agent reads the code and proposes a plan first.",
  points: [
    "Nothing is edited, run or sent while plan mode is on.",
    "The plan opens beside the chat. Accept it, reject it or say what should change.",
    "Close it whenever you like. Plan in the side panel opens it again.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
