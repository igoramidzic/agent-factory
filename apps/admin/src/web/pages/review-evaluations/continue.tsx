import { PlayIcon } from "lucide-react";
import { useId, useState } from "react";
import type { EvaluationDetail } from "@af/admin-api";
import { useChange } from "@/components/evaluations/actions";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { post, type Json } from "@/lib/api";
import { formatNumber, formatShort } from "@/lib/format";
import { LimitInput, limitOf, limitText } from "./limit-input";

type Detail = Json<EvaluationDetail>;

/** Lets what is left of an evaluation run, and what failed once more. */
export function Continue({ evaluation }: { evaluation: Detail }) {
  const { id, stopped, tokenLimit, used, state } = evaluation;
  const spent = stopped === "tokens" || (tokenLimit !== null && used >= tokenLimit);
  const [asking, setAsking] = useState(false);
  const [limit, setLimit] = useState("");
  const input = useId();
  const go = useChange(
    "/evaluations",
    (tokenLimit: number | null) => post(`/evaluations/${id}/continue`, { tokenLimit }),
    () => setAsking(false),
  );
  const wanted = limitOf(limit);
  const enough = wanted === null || (wanted !== undefined && wanted > used);
  const label = state === "finished" ? "Run the failed ones again" : "Go on";
  return (
    <div className="grid justify-items-start gap-2">
      <Button
        disabled={go.isPending}
        onClick={() => {
          if (!spent) return go.mutate(tokenLimit);
          setLimit(limitText(tokenLimit && 2 * tokenLimit));
          setAsking(true);
        }}
      >
        <PlayIcon />
        {label}
      </Button>
      {!asking && <Refusal error={go.error} />}
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="sm:max-w-md">
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault();
              if (enough) go.mutate(wanted ?? null);
            }}
          >
            <DialogHeader>
              <DialogTitle>How many tokens may it use?</DialogTitle>
              <DialogDescription>
                It has used {formatShort(used)} so far
                {tokenLimit && ` of the ${formatShort(tokenLimit)} that it could`}. The new limit is
                for all of it, with what it has used already.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <label htmlFor={input} className="font-medium">
                Token limit
              </label>
              <LimitInput id={input} value={limit} onChange={setLimit} />
              {!enough && (
                <p className="text-muted-foreground">
                  It has to be more than {formatNumber(used)} tokens, or empty.
                </p>
              )}
            </div>
            <Refusal error={go.error} />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={!enough || go.isPending}>
                Go on
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
