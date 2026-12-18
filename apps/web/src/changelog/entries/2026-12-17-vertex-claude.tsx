import { WorkflowIcon } from "lucide-react";
import { useState } from "react";
import { ModelPicker } from "@/components/model-picker";
import type { ChangelogNote } from "@/changelog";
import { defaultChoice } from "@/lib/models";

const models = {
  available: ["hydrogen-1", "neon-2", "argon-3"],
  default: "neon-2",
  effort: "medium" as const,
};

function Demo() {
  const [value, setValue] = useState(defaultChoice(models));
  return (
    <div className="flex items-center justify-end border bg-card p-2">
      <ModelPicker value={value} models={models} onChange={setValue} />
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 5,
  icon: WorkflowIcon,
  title: "Choose a model for each task",
  summary: "Pick a model and how hard it thinks, next to the send button.",
  points: [
    "Slide through the recommended models, from quick to most thorough.",
    "Or choose one model from the list and slide through its thinking levels.",
    "The choice writes and reviews the code and stays with the task for follow-ups.",
  ],
  Demo,
};
