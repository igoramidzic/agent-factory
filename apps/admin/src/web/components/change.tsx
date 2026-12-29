import type { ReactNode } from "react";
import { TONES } from "@/components/state";
import { changeOf, type Part } from "@/lib/feedback";
import { formatShare, formatShort } from "@/lib/format";

/** A number against that of the time before. More use is neither good nor bad, so it has no colour. */
export function Change({
  now,
  before,
  format = formatShort,
}: {
  now: number | null;
  before: number | null;
  format?: (value: number) => string;
}) {
  if (now === null || before === null || (!now && !before)) return null;
  if (!before) return <span className="block">None in the time before</span>;
  const change = Math.round(((now - before) / before) * 100);
  return (
    <span className="block">
      {change === 0
        ? "As much as before"
        : // Ten times as much is easier to grasp than 900% more.
          change > 300
          ? `Up from ${format(before)}`
          : `${change > 0 ? "Up" : "Down"} ${Math.abs(change) || "<1"}% from ${format(before)}`}
    </span>
  );
}

/** A share against that of the time before. It has a colour only where it is more than chance. */
export function ShareChange({
  now,
  before,
  better,
}: {
  now: Part;
  before: Part;
  better: "up" | "down";
}): ReactNode {
  const change = changeOf(now, before);
  if (!change) return null;
  const past = formatShare(before.count, before.of);
  return (
    <span className="block">
      {change.clear ? (
        <span
          className={
            TONES[
              now.count / now.of > before.count / before.of === (better === "up") ? "good" : "bad"
            ]
          }
        >
          {now.count / now.of > before.count / before.of ? "Up" : "Down"} from {past}
        </span>
      ) : (
        `${past} before, too close to tell`
      )}
    </span>
  );
}
