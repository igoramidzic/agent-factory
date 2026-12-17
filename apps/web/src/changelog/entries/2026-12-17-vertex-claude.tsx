import { WorkflowIcon } from "lucide-react";
import { useState } from "react";
import { ModelPicker } from "@/components/model-picker";
import type { ChangelogNote } from "@/changelog";

function Demo() {
  const [value, setValue] = useState("Gemini");
  return (
    <div className="flex items-center border bg-card p-2">
      <ModelPicker
        value={value}
        models={{ available: ["Gemini", "Claude"], default: "Gemini" }}
        onChange={setValue}
      />
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  icon: WorkflowIcon,
  title: "Choose a model for each task",
  summary: "Pick a model next to the repository when your team offers a choice.",
  points: [
    "The same model writes and reviews the code and stays with the task for follow-ups.",
    "Leave the default selected or choose another model, including Claude on Vertex AI.",
  ],
  Demo,
};
