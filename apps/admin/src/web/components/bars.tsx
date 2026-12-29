import { Timeline, type Series, type TimelineProps } from "@/components/timeline";
import { formatDuration } from "@/lib/format";
import { durationTicks, ticksFor } from "@/lib/scale";
import { cn } from "@/lib/utils";

/** One part of each bar. The first stands on the ground. */
export interface Part<T> extends Series<T> {
  value: (row: T) => number;
}

/** Bars over time, one for each day or week. */
export function Bars<T>({ parts, ...chart }: TimelineProps<T, Part<T>>) {
  const sum = (row: T) => parts.reduce((sum, { value }) => sum + value(row), 0);
  const ticks = ticksFor(Math.max(0, ...chart.rows.map(sum)));
  const top = ticks.at(-1)!;
  return (
    <Timeline
      {...chart}
      parts={parts}
      ticks={ticks}
      column={(row) =>
        parts.map(({ label, value, className }) =>
          value(row) ? (
            <div
              key={label}
              className={cn("min-h-0.5 w-full max-w-6", className)}
              style={{ height: `${(value(row) / top) * 100}%` }}
            />
          ) : null,
        )
      }
    />
  );
}

/** A line has the colour of its mark in the legend. */
const STROKES: Record<string, string> = {
  "bg-chart-1": "stroke-chart-1",
  "bg-chart-2": "stroke-chart-2",
  "bg-chart-3": "stroke-chart-3",
};

/** Lines over time for how long something took, in milliseconds. A day without any leaves a gap. */
export function Durations<T>({ parts, rows, ...chart }: Omit<TimelineProps<T>, "format">) {
  const ticks = durationTicks(
    Math.max(0, ...rows.flatMap((row) => parts.map(({ value }) => value(row) ?? 0))),
  );
  const top = ticks.at(-1)!;
  const left = (index: number) => ((index + 0.5) / rows.length) * 100;
  const down = (value: number) => (1 - value / top) * 100;
  return (
    <Timeline
      {...chart}
      rows={rows}
      parts={parts}
      ticks={ticks}
      tick={formatDuration}
      format={formatDuration}
    >
      {(active) => (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          {parts.map(({ label, value, className }) => {
            const runs = stretches(rows.map(value));
            return (
              <div key={label}>
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className={cn(
                    "absolute inset-0 size-full overflow-visible fill-none",
                    STROKES[className],
                  )}
                >
                  {runs.map((run) => (
                    <polyline
                      key={run[0]!.index}
                      points={run
                        .map(({ index, value }) => `${left(index)},${down(value)}`)
                        .join(" ")}
                      strokeLinejoin="round"
                      className="stroke-2 [vector-effect:non-scaling-stroke]"
                    />
                  ))}
                </svg>
                {runs.flatMap((run) =>
                  run
                    // One day by itself makes no line.
                    .filter(({ index }) => run.length === 1 || index === active)
                    .map(({ index, value }) => (
                      <span
                        key={index}
                        className={cn("absolute size-2 -translate-1/2 ring-2 ring-card", className)}
                        style={{ left: `${left(index)}%`, top: `${down(value)}%` }}
                      />
                    )),
                )}
              </div>
            );
          })}
        </div>
      )}
    </Timeline>
  );
}

/** The parts of a line between its gaps. */
export function stretches(values: (number | null)[]): { index: number; value: number }[][] {
  const runs: { index: number; value: number }[][] = [];
  for (const [index, value] of values.entries()) {
    if (value === null) continue;
    if (index === 0 || values[index - 1] === null) runs.push([]);
    runs.at(-1)!.push({ index, value });
  }
  return runs;
}

/** How something came and went, as small as a word. Its numbers are beside it. */
export function Spark({ values, className }: { values: number[]; className?: string }) {
  const most = Math.max(1, ...values);
  return (
    <span aria-hidden="true" className="flex h-6 w-full items-end gap-px border-b border-border">
      {values.map((value, index) => (
        <span
          key={index}
          className={cn("min-w-0 flex-1", value ? "min-h-0.5 bg-chart-1" : "", value && className)}
          style={{ height: `${(value / most) * 100}%` }}
        />
      ))}
    </span>
  );
}

/** How much of the largest one a row has, beside its number. */
export function ShareBar({ share, className }: { share: number; className?: string }) {
  return (
    <span aria-hidden="true" className="block h-2 w-full bg-muted">
      <span
        className={cn("block h-full bg-chart-1", className)}
        style={{ width: `${Math.max(share > 0 ? 1 : 0, Math.min(1, share) * 100)}%` }}
      />
    </span>
  );
}
