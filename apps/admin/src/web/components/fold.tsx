import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

/** A line that opens to show the rest. */
export const Fold = ({
  title,
  aside,
  open = false,
  onOpenChange,
  children,
}: {
  title: ReactNode;
  aside?: ReactNode;
  open?: boolean;
  /** For whoever keeps by themselves which ones are open. */
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) => (
  <Collapsible {...(onOpenChange ? { open, onOpenChange } : { defaultOpen: open })}>
    <CollapsibleTrigger className="w-full items-start gap-2 px-4 py-2.5 hover:bg-foreground/[0.03] focus-visible:ring-inset">
      <ChevronRightIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
      />
      <span className="min-w-0 flex-1">{title}</span>
      {aside && <span className="shrink-0 text-muted-foreground tabular-nums">{aside}</span>}
    </CollapsibleTrigger>
    <CollapsibleContent>{children}</CollapsibleContent>
  </Collapsible>
);
