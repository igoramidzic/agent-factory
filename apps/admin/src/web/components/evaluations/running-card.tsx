import type { ReactNode } from "react";
import { Link } from "react-router";
import { Panel } from "@/components/page";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

/** How far something has come. */
export function Bar({
  over,
  all,
  running = 0,
  label,
  busy = true,
  className,
}: {
  over: number;
  all: number;
  /** How much of the rest goes on right now. It is paler than what is over. */
  running?: number;
  /** For a screen reader. */
  label: string;
  busy?: boolean;
  className?: string;
}) {
  const share = (some: number) => `${all ? (some / all) * 100 : 0}%`;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuenow={over}
      aria-valuemax={all}
      className={cn("flex h-1.5 bg-foreground/10", className)}
    >
      <div
        className={cn("h-full", busy ? "bg-info" : "bg-chart-2")}
        style={{ width: share(over) }}
      />
      {busy && running > 0 && (
        <div
          className="h-full animate-breathe bg-info/40 motion-reduce:animate-none"
          style={{ width: share(running) }}
        />
      )}
    </div>
  );
}

/** Something that goes on right now, large enough to follow from afar. */
export function RunningCard({
  to,
  title,
  mark,
  about,
  over,
  all,
  actions,
  children,
}: {
  to: string;
  title: string;
  /** What kind of thing it is, beside its title. */
  mark?: ReactNode;
  about: ReactNode;
  over: number;
  all: number;
  actions?: ReactNode;
  /** What came out so far. */
  children?: ReactNode;
}) {
  return (
    <Panel className="grid grid-cols-[minmax(0,1fr)] gap-4 border-l-2 border-info p-4 max-md:[border-inline:0]">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="grid min-w-0 gap-0.5">
          <div className="flex flex-wrap items-center gap-x-2">
            <h3 className="text-sm font-medium [overflow-wrap:anywhere]">
              <Link
                to={to}
                className="underline-offset-4 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
              >
                {title}
              </Link>
            </h3>
            {mark}
          </div>
          <p className="text-muted-foreground">{about}</p>
        </div>
        {actions}
      </div>
      <div className="grid gap-1.5">
        <Bar over={over} all={all} label={`How far ${title} is`} className="h-2" />
        <p className="flex justify-between gap-4 text-muted-foreground tabular-nums">
          <span>
            {formatNumber(over)} of {formatNumber(all)}
          </span>
          <span>{all ? Math.floor((over / all) * 100) : 0}%</span>
        </p>
      </div>
      {children}
    </Panel>
  );
}
