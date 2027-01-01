/** Numbers of an evaluation, with what they mean. */

import type { Score, Share } from "@af/admin-api";
import { Panel } from "@/components/page";
import type { Json } from "@/lib/api";
import { formatNumber, formatShare } from "@/lib/format";

/** One number from 0 to 100 that an evaluation is about, and what it means. */
export function RangePanel({
  label,
  unit,
  score,
  children: say,
}: {
  label: string;
  /** What stands behind the number. */
  unit: string;
  score: Json<Score>;
  children: (low: number, high: number) => string;
}) {
  const [value, low, high] = [score.value, score.low, score.high].map(Math.round) as [
    number,
    number,
    number,
  ];
  return (
    <Panel className="flex flex-wrap items-center gap-x-10 gap-y-4 p-4 md:px-6 md:py-5">
      <dl>
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="whitespace-nowrap tabular-nums">
          <span className="text-5xl font-semibold tracking-tight">{value}</span>
          <span className="text-xl text-muted-foreground">{unit}</span>
        </dd>
      </dl>
      <div className="grid min-w-60 flex-1 gap-3">
        <div aria-hidden="true" className="grid gap-1.5">
          <div className="h-4 bg-muted">
            <div className="h-full bg-chart-1" style={{ width: `${value}%` }} />
          </div>
          <div className="relative h-2">
            <div
              className="absolute h-full border-x border-t border-muted-foreground"
              style={{ left: `${low}%`, right: `${100 - high}%` }}
            />
          </div>
        </div>
        <p className="max-w-3xl leading-relaxed text-muted-foreground">{say(low, high)}</p>
      </div>
    </Panel>
  );
}

/** "28 of 33", and how much that is. */
export const ShareOf = ({ share: { count, of } }: { share: Share }) =>
  of ? (
    <span className="whitespace-nowrap">
      {formatShare(count, of)}{" "}
      <span className="text-muted-foreground">
        {formatNumber(count)} of {formatNumber(of)}
      </span>
    </span>
  ) : (
    <span className="text-muted-foreground">–</span>
  );

/** The further from the background, the more of it. What is written on it can be read on each. */
export function shadeOf({ count, of }: Share): string {
  const share = of ? count / of : 0;
  if (share >= 1) return "bg-foreground/[0.88] text-background";
  if (share > 2 / 3) return "bg-foreground/40";
  if (share > 1 / 3) return "bg-foreground/[0.22]";
  return share ? "bg-foreground/10" : "";
}
