import type { ReactNode } from "react";
import { Link } from "react-router";
import { Panel } from "@/components/page";
import { cn } from "@/lib/utils";

/** A few numbers side by side. */
export function Stats({ children }: { children: ReactNode }) {
  return (
    <Panel>
      <dl className="grid grid-cols-2 gap-px bg-border md:grid-flow-col md:auto-cols-fr md:grid-cols-none [&>*]:bg-card max-md:[&>*:last-child:nth-child(odd)]:col-span-2">
        {children}
      </dl>
    </Panel>
  );
}

export function Stat({
  label,
  value,
  hint,
  to,
}: {
  label: string;
  value: ReactNode;
  /** What the number is made of or compared with. */
  hint?: ReactNode;
  to?: string;
}) {
  return (
    <div
      className={cn(
        "relative flex flex-col gap-0.5 px-4 py-3",
        to && "hover:bg-[color-mix(in_oklab,var(--card),var(--foreground)_3%)]",
      )}
    >
      <dt className="text-muted-foreground">
        {to ? (
          <Link
            to={to}
            className="outline-none after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-ring"
          >
            {label}
          </Link>
        ) : (
          label
        )}
      </dt>
      <dd className="text-xl font-semibold tracking-tight">{value}</dd>
      {hint && <dd className="text-muted-foreground">{hint}</dd>}
    </div>
  );
}
