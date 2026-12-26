import { ListTodoIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { Checklist } from "@/components/checklist";
import { Button } from "@/components/ui/button";

const steps = ["Find where search is cleared", "Fix the shortcut", "Run the tests"];
const request = "Add a test for it too";

function Demo() {
  const [asked, setAsked] = useState(false);
  return (
    <div className="grid grid-cols-1 gap-3 text-sm">
      <Checklist
        checklist={{
          intro: "I'll fix the shortcut that clears search.",
          steps: asked ? [...steps.slice(0, 2), "Add a test", ...steps.slice(2)] : steps,
          done: 1,
        }}
        state="working"
      />
      <Button
        type="button"
        variant="outline"
        className="justify-self-start"
        onClick={() => setAsked(!asked)}
      >
        {asked ? "Start over" : `Send “${request}”`}
      </Button>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 7,
  icon: ListTodoIcon,
  title: "Follow the agent step by step",
  summary: "For longer work, the agent lists its steps and checks them off as it goes.",
  points: [
    "The list stays at the end of the chat, with what the agent is doing right now under it.",
    "Send a message while it works, and the agent changes the steps that are left.",
    "Once it has answered, the list folds away with the rest of the work.",
  ],
  Demo,
};
