import type { ReactNode } from "react";
import { Link } from "react-router";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface LinkTab {
  value: string;
  label: string;
  to: string;
  count?: number;
}

/** Views of one thing, each with an address of its own. */
export function LinkTabs({
  tabs,
  value,
  label,
  className,
}: {
  tabs: LinkTab[];
  value: string;
  label: string;
  className?: string;
}): ReactNode {
  return (
    <nav
      aria-label={label}
      className={cn("-mx-4 flex overflow-x-auto border-b px-4 md:mx-0 md:px-0", className)}
    >
      {tabs.map(({ value: tab, label, to, count }) => (
        <Link
          key={tab}
          to={to}
          replace
          preventScrollReset
          aria-current={tab === value ? "page" : undefined}
          className="flex h-10 items-center gap-1.5 border-b-2 border-transparent px-3 font-medium whitespace-nowrap text-muted-foreground outline-none first:pl-0 hover:text-foreground focus-visible:bg-foreground/[0.06] aria-[current]:border-foreground aria-[current]:text-foreground"
        >
          {label}
          {count !== undefined && (
            <span className="font-normal text-muted-foreground tabular-nums">
              {formatNumber(count)}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
