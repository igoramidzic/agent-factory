import { useLayoutEffect, useRef, useState } from "react";
import type { JobLine } from "../../server/codebase-index/job";
import { Panel } from "@/components/page";
import { Button } from "@/components/ui/button";
import type { Json } from "@/lib/api";
import { formatClock, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

const COLOURS = { INFO: "", WARNING: "text-warning", ERROR: "text-negative" };

const written = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/** What the job writes. It stays at the newest line until somebody scrolls up. */
export function JobLog({ lines, live }: { lines: Json<JobLine>[]; live: boolean }) {
  const [problems, setProblems] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const bad = lines.filter(({ severity }) => severity !== "INFO");
  // Where everything is a problem, there is nothing to choose.
  const mixed = bad.length > 0 && bad.length < lines.length;
  const shown = problems && mixed ? bad : lines;
  useLayoutEffect(() => {
    if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown.length]);
  return (
    <Panel>
      <div className="flex min-h-11 items-center justify-between gap-4 border-b px-4 py-1.5">
        <h3 className="font-medium">Log</h3>
        {mixed && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={problems}
            onClick={() => setProblems(!problems)}
          >
            {problems ? "Show everything" : `Only problems (${formatNumber(bad.length)})`}
          </Button>
        )}
      </div>
      <div
        ref={box}
        role="log"
        aria-label="Log of the run"
        tabIndex={0}
        onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
          following.current = scrollHeight - scrollTop - clientHeight < 40;
        }}
        className="max-h-80 overflow-y-auto px-4 py-2 font-mono text-[0.8125rem] leading-relaxed outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {shown.map(({ number, at, severity, message, fields }) => (
          <div key={number} className="flex gap-3 py-0.5">
            <time dateTime={at} className="shrink-0 text-muted-foreground">
              {formatClock(at)}
            </time>
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className={cn(COLOURS[severity])}>
                {severity !== "INFO" && <span className="sr-only">{severity}: </span>}
                {message}
              </span>
              {Object.entries(fields).map(([name, value]) => (
                <span key={name} className="ml-3 inline-block text-muted-foreground">
                  {name}: <span className="text-foreground/80">{written(value)}</span>
                </span>
              ))}
            </span>
          </div>
        ))}
        {!shown.length && (
          <p className="text-muted-foreground">
            {live
              ? "Nothing yet. It writes a line each minute, and one for each problem."
              : "It wrote nothing."}
          </p>
        )}
      </div>
    </Panel>
  );
}
