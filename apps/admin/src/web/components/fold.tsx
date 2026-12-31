import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A line that opens to show the rest. */
export function Fold({
  title,
  aside,
  open: start = false,
  children,
}: {
  title: ReactNode;
  aside?: ReactNode;
  open?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(start);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer items-start gap-2 px-4 py-2.5 text-left outline-none hover:bg-foreground/[0.03] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn("mt-0.5 size-4 shrink-0 transition-transform", open && "rotate-90")}
        />
        <span className="min-w-0 flex-1">{title}</span>
        {aside && <span className="shrink-0 text-muted-foreground tabular-nums">{aside}</span>}
      </button>
      {open && children}
    </>
  );
}
