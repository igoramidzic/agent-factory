import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Panel } from "@/components/page";

/** What few need to choose. It is closed until somebody opens it. */
export const MoreOptions = ({ open, children }: { open: boolean; children: ReactNode }) => (
  <details className="group" open={open || undefined}>
    <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-sm font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
      <ChevronRightIcon
        aria-hidden="true"
        className="size-4 text-muted-foreground transition-transform group-open:rotate-90"
      />
      More options
    </summary>
    <Panel className="mt-3 grid gap-x-10 gap-y-6 p-4 md:grid-cols-2">{children}</Panel>
  </details>
);
