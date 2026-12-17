import { WorkflowIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";

export const entry: ChangelogNote = {
  kind: "new",
  icon: WorkflowIcon,
  title: "Use Claude on Vertex AI",
  summary: "Teams using Vertex AI can choose Claude or Gemini for each role.",
  points: [
    "Try Claude for writing code and keep Gemini for independent reviews, or switch the roles.",
    "Both models use your existing Google Cloud credentials.",
  ],
};
