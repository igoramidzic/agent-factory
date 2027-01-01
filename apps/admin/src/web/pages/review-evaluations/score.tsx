/** The score of a reviewer, and what it is made of. */

import type { Score } from "@af/admin-api";
import { RangePanel } from "@/components/evaluations/numbers";
import type { Json } from "@/lib/api";
import { formatNumber } from "@/lib/format";

export const SCORE_TEXT =
  "100 means that it found every planted bug and raised no false alarm. Missing a bug and raising a false alarm lower it alike. The bar is the range in which the score would lie on other pull requests of this kind, 19 times out of 20.";

/** A score from 0 to 100, with the range in which it could lie. */
export function ScoreBar({ score }: { score: Json<Score> | null }) {
  if (!score) return <span className="text-muted-foreground">None yet</span>;
  const [value, low, high] = [score.value, score.low, score.high].map(Math.round);
  return (
    <span className="flex items-center gap-3">
      <span className="w-7 text-right text-sm font-semibold tabular-nums">{value}</span>
      <span title={`Between ${low} and ${high}`} className="relative h-4 w-28 sm:w-40">
        <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px bg-border" />
        <span
          aria-hidden="true"
          className="absolute top-1/2 h-1 -translate-y-1/2 bg-chart-3"
          style={{ left: `${low}%`, right: `${100 - high!}%` }}
        />
        <span
          aria-hidden="true"
          className="absolute top-1/2 size-2 -translate-1/2 bg-chart-1 ring-2 ring-card"
          style={{ left: `${value}%` }}
        />
        <span className="sr-only">
          between {low} and {high}
        </span>
      </span>
    </span>
  );
}

/** The score of one evaluation, large and on its scale, with the range in which it could lie. */
export const ScorePanel = ({ score }: { score: Json<Score> }) => (
  <RangePanel label="Score" unit=" of 100" score={score}>
    {(low, high) =>
      `100 means every planted bug found and no false alarm. On other pull requests like these, it would mostly lie between ${low} and ${high}.`
    }
  </RangePanel>
);

/** How many false alarms there are to a review. */
export const formatRate = (value: number) => formatNumber(Number(value.toFixed(value < 1 ? 2 : 1)));
