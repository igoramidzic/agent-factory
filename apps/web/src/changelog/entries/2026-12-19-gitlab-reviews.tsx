import { GitPullRequestIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { ReviewPatch } from "@/components/review-diff";

function Demo() {
  return (
    <ReviewPatch
      index={-1}
      file={{
        oldPath: "prices.ts",
        newPath: "prices.ts",
        status: "modified",
        omitted: null,
        lines: [
          { old: 12, new: null, text: "-return total" },
          { old: null, new: 12, text: "+return round(total)" },
        ],
      }}
    />
  );
}
export const entry: ChangelogNote = {
  sequence: 3,
  kind: "new",
  icon: GitPullRequestIcon,
  title: "Review GitLab changes privately",
  summary: "Where enabled, open a merge request and ask about the exact changes on GitLab.",
  points: [
    "Find your own merge requests, see who needs your review or paste a GitLab link.",
    "Inspect changes, discussions and checks together. Questions stay private.",
    "See which revision each answer covers after a new push.",
  ],
  Demo,
  action: { label: "Open Reviews", to: "/reviews" },
};
