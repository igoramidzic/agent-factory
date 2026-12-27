import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** A list with columns. On a narrow screen, columns that can be missed are left out by the page. */
export function Table({ className, ...props }: ComponentProps<"table">) {
  return (
    <div data-slot="table-container" className="relative w-full overflow-x-auto">
      <table className={cn("w-full border-collapse text-left", className)} {...props} />
    </div>
  );
}

export const Head = ({ className, ...props }: ComponentProps<"thead">) => (
  <thead
    className={cn("text-muted-foreground [&_tr]:hover:bg-transparent", className)}
    {...props}
  />
);

export const Body = (props: ComponentProps<"tbody">) => <tbody {...props} />;

/** Any column can be the last one that is shown, so the row has the room at its end, not a cell. */
export const Row = ({ className, ...props }: ComponentProps<"tr">) => (
  <tr
    className={cn(
      "relative border-b after:table-cell after:w-2 after:pl-2 last:border-b-0 hover:bg-foreground/[0.03] has-[a[data-row]:focus-visible]:bg-foreground/[0.06]",
      className,
    )}
    {...props}
  />
);

/** The room at the edges is that of the panel around it. */
const CELL = "px-2 py-2.5 align-top first:pl-4";

export const Column = ({ className, ...props }: ComponentProps<"th">) => (
  <th
    scope="col"
    className={cn(CELL, "py-2 align-bottom font-medium whitespace-nowrap", className)}
    {...props}
  />
);

export const Cell = ({ className, ...props }: ComponentProps<"td">) => (
  <td className={cn(CELL, className)} {...props} />
);

/** Numbers stand under each other. */
export const NUMBER = "text-right tabular-nums";
