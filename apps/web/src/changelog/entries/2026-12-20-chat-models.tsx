import { BoxIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ModelChange } from "@/components/model-change";
import { ModelPicker } from "@/components/model-picker";
import { defaultChoice } from "@/lib/models";

const models = { available: ["neon-2", "argon-3"], default: "neon-2" };

function Demo() {
  const [choice, setChoice] = useState(defaultChoice(models));
  return (
    <div className="grid grid-cols-1 justify-items-end">
      {choice.model !== models.default && (
        <ModelChange from={models.default} to={choice.model} pending />
      )}
      <ModelPicker inChat models={models} value={choice} onChange={setChoice} />
    </div>
  );
}

export const entry: ChangelogNote = {
  sequence: 3,
  kind: "new",
  icon: BoxIcon,
  title: "Switch models in the same chat",
  summary: "Choose a model for your next message or adjust how much it thinks.",
  points: [
    "Select the model beside Send. A line in the chat marks where you switched.",
    "Slide through recommended combinations or select one model to adjust only its thinking.",
    "If a reply is in progress, your new settings apply to the next queued turn.",
  ],
  Demo,
  action: { label: "New chat", to: "/tasks" },
};
