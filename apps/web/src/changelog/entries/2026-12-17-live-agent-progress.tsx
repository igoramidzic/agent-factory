import { ChevronRightIcon, LoaderIcon, RadioIcon } from "lucide-react";
import type { ChangelogNote } from "@/changelog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

const STEPS = ["Read src/cart/total.ts", "Searched for “discount”", "Ran pnpm test cart"];

function Demo() {
  return (
    <div className="grid gap-3 border border-foreground/30 bg-card p-3 shadow-sm">
      <p>The discount is applied twice. I’ll move it into the total.</p>
      <Collapsible>
        <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring">
          <ChevronRightIcon
            aria-hidden="true"
            className="size-4 transition-transform group-data-open:rotate-90"
          />
          {STEPS.length} routine steps
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="mt-2 ml-2 grid gap-1 border-l pl-4 font-mono text-[0.8125rem] text-muted-foreground">
            {STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
      <p className="flex items-center gap-1.5 text-info">
        <LoaderIcon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
        Editing src/cart/total.ts
      </p>
    </div>
  );
}

export const entry: ChangelogNote = {
  kind: "improved",
  sequence: 1,
  icon: RadioIcon,
  title: "See what the agent is doing right now",
  summary: "Task pages show live progress and tuck the routine steps out of the way.",
  points: [
    "The current step updates as the agent works.",
    "File reads, searches and commands fold into one line. Open it when you want the detail.",
    "Task titles are written for you and update in place.",
  ],
  Demo,
  action: { label: "Open your tasks", to: "/tasks" },
};
