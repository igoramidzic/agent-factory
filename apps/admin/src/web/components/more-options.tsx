import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Panel } from "@/components/page";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

/** What few need to choose. It is closed until somebody opens it. */
export const MoreOptions = ({ open, children }: { open: boolean; children: ReactNode }) => (
  <Collapsible defaultOpen={open}>
    <CollapsibleTrigger className="w-fit items-center gap-1.5 text-sm font-medium">
      <ChevronRightIcon
        aria-hidden="true"
        className="size-4 text-muted-foreground motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
      />
      More options
    </CollapsibleTrigger>
    {/* Wider than the panel, whose edge would be cut off. */}
    <CollapsibleContent className="-mx-4 px-4">
      <div className="pt-3 pb-px">
        <Panel className="grid gap-x-10 gap-y-6 p-4 md:grid-cols-2">{children}</Panel>
      </div>
    </CollapsibleContent>
  </Collapsible>
);
