import { CheckIcon, ZapIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const RUNS = {
  first: ["Start a container", "Clone the repository", "Install dependencies", "Get to work"],
  followUp: ["Refresh the workspace", "Get to work"],
};

function Steps({ steps }: { steps: readonly string[] }) {
  return (
    <ol className="grid min-h-35 content-start gap-2">
      {steps.map((step, index) => (
        <li
          key={step}
          className="flex items-center gap-2 motion-safe:animate-enter"
          style={{ animationDelay: `${index * 180}ms` }}
        >
          <CheckIcon aria-hidden="true" className="size-4 text-positive" /> {step}
        </li>
      ))}
    </ol>
  );
}

function Demo() {
  const [run, setRun] = useState("followUp");
  return (
    <Tabs
      value={run}
      onValueChange={setRun}
      className="border border-foreground/30 bg-card p-3 shadow-sm"
    >
      <TabsList>
        <TabsTrigger value="first">First message</TabsTrigger>
        <TabsTrigger value="followUp">Follow-up</TabsTrigger>
      </TabsList>
      <TabsContent value="first" className="pt-2">
        <Steps steps={RUNS.first} />
      </TabsContent>
      <TabsContent value="followUp" className="pt-2">
        <Steps steps={RUNS.followUp} />
      </TabsContent>
    </Tabs>
  );
}

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 2,
  icon: ZapIcon,
  title: "Follow-ups pick up where you left off",
  summary: "A task’s container now waits a few minutes for your next message.",
  points: [
    "Reply soon after a task finishes and the agent reuses the same workspace.",
    "Keeping the task open while you read gives you a little longer.",
    "Finished early? Release the workspace from its container page.",
  ],
  Demo,
  action: { label: "See your containers", to: "/containers" },
};
