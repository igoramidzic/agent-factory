/** Chooses evaluations in a list, to compare them in a report. */

import { FilePlusIcon } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { MOST } from "@/lib/evaluations/reports";
import { count } from "@/lib/format";

export interface Selection {
  chosen: string[];
  set: (chosen: string[]) => void;
}

/** In a row that is a link as a whole, so it lies above that. */
export function Choose({
  id,
  name,
  selection: { chosen, set },
}: {
  id: string;
  name: string;
  selection: Selection;
}) {
  const is = chosen.includes(id);
  const full = !is && chosen.length >= MOST;
  return (
    <span
      title={full ? `A report compares ${MOST} evaluations at most` : undefined}
      className="relative z-10 -m-2 flex p-2"
    >
      <Checkbox
        aria-label={`Choose ${name}`}
        checked={is}
        disabled={full}
        onCheckedChange={() => set(is ? chosen.filter((one) => one !== id) : [...chosen, id])}
      />
    </span>
  );
}

/** Stays in view while somebody goes on choosing. */
export function CompareBar({
  selection: { chosen, set },
  to,
}: {
  selection: Selection;
  to: (...evaluations: string[]) => string;
}) {
  return (
    <div role="status" className="sticky bottom-4 z-20 empty:hidden">
      {chosen.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-2 border-foreground bg-card px-4 py-2.5">
          <p>
            <span className="font-medium">{count(chosen.length, "evaluation")} chosen.</span>{" "}
            <span className="text-muted-foreground">
              {chosen.length === 1
                ? `Choose up to ${MOST - 1} more to compare them.`
                : "The report counts what all of them have tried."}
            </span>
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => set([])}>
              Clear
            </Button>
            <Button asChild>
              <Link to={to(...chosen)}>
                <FilePlusIcon />
                {chosen.length === 1 ? "Make a report" : "Compare in a report"}
              </Link>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
