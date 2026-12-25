import { FileDiffIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { ChangesPanel } from "@/components/changes-panel";

const file = (path: string, before: string, after: string) => ({
  path,
  oldPath: null,
  status: "modified" as const,
  binary: false,
  additions: 1,
  deletions: 1,
  diff: `@@ -1 +1 @@\n-${before}\n+${after}`,
});
const examples = {
  website: file("src/checkout.ts", "submit({ items });", "submit({ items, orderNumber });"),
  api: file("src/orders.ts", "type Order = { items };", "type Order = { items, orderNumber };"),
};
type Name = keyof typeof examples;
const names: Name[] = ["website", "api"];

function Demo() {
  const [name, setName] = useState<Name>("website");
  return (
    <div className="h-52 border">
      <ChangesPanel
        changes={{ baseBranch: "main", baseSha: null, branch: null, files: [examples[name]] }}
        repositories={names.map((repo) => ({
          tla: "example",
          repo,
          slug: "example/" + repo,
          working: repo === "website",
          files: 1,
          additions: 1,
          deletions: 1,
        }))}
        repository={{ tla: "example", repo: name }}
        onRepository={({ repo }) => setName(repo as Name)}
      />
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "new",
  sequence: 4,
  icon: FileDiffIcon,
  title: "One chat can change every repository",
  summary:
    "In a project with several repositories, a chat now edits any of them, not only the first.",
  points: [
    "Ask for a change that spans repositories. The assistant moves between them and keeps a private draft for each.",
    "Choose a repository at the top of Changes to see what changed there.",
    "Create a pull or merge request for each one from the chat’s details.",
  ],
  Demo,
  action: { label: "New chat", to: "/" },
};
