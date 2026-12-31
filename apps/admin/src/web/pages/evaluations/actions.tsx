import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CopyPlusIcon, PlayIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { EvaluationDetail } from "@af/admin-api";
import { LimitInput, limitOf, limitText } from "@/components/limit-input";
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
import { to } from "@/lib/links";

type Detail = Json<EvaluationDetail>;

/** Everything that is shown of evaluations can depend on what was changed. */
export function useChange<T>(change: (input: T) => Promise<unknown>, onDone?: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: () => onDone?.(),
    onSettled: () =>
      client.invalidateQueries({
        predicate: ({ queryKey: [path] }) => String(path).startsWith("/evaluations"),
      }),
  });
}

/** Nothing is lost by it: what is left can go on later. */
export function StopButton({
  evaluation: { id, stopped },
}: {
  evaluation: Pick<Detail, "id" | "stopped">;
}) {
  const stop = useChange(() => post(`/evaluations/${id}/stop`));
  return (
    // It lies above a row that is a link as a whole.
    <span className="relative z-10 flex flex-wrap items-center gap-2">
      <Refusal error={stop.error} />
      <Button
        variant="outline"
        disabled={stop.isPending || !!stopped}
        onClick={() => stop.mutate(undefined)}
      >
        <SquareIcon />
        {stopped ? "Stopping…" : "Stop"}
      </Button>
    </span>
  );
}

/** What can be done with an evaluation as a whole. */
export function EvaluationActions({ evaluation }: { evaluation: Detail }) {
  const { id, state } = evaluation;
  return (
    <>
      {state === "running" ? (
        <StopButton evaluation={evaluation} />
      ) : (
        <Button variant="outline" asChild>
          <Link to={to.newEvaluation({ like: id })}>
            <CopyPlusIcon />
            Start one like it
          </Link>
        </Button>
      )}
      <Delete evaluation={evaluation} />
    </>
  );
}

/** Lets what is left of an evaluation run, and what failed once more. */
export function Continue({ evaluation }: { evaluation: Detail }) {
  const { id, stopped, tokenLimit, used, state } = evaluation;
  const spent = stopped === "tokens" || (tokenLimit !== null && used >= tokenLimit);
  const [asking, setAsking] = useState(false);
  const [limit, setLimit] = useState("");
  const input = useId();
  const go = useChange(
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

function Delete({ evaluation: { id, kind } }: { evaluation: Detail }) {
  const [asking, setAsking] = useState(false);
  const navigate = useNavigate();
  const remove = useChange(
    () => post(`/evaluations/${id}/delete`),
    // Back to the list that it was in.
    () => void navigate(to.evaluations({ kind: kind === "judges" ? kind : undefined })),
  );
  return (
    <>
      <Button
        variant="outline"
        size="icon"
        aria-label="Delete this evaluation"
        title="Delete this evaluation"
        onClick={() => {
          remove.reset();
          setAsking(true);
        }}
      >
        <Trash2Icon />
      </Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this evaluation?</DialogTitle>
            <DialogDescription>
              {kind === "judges"
                ? "Its results are gone for good, and no longer count for how far this judge can be trusted."
                : "Its reviews and grades are gone for good, with what people said of them. They no longer count in the comparison of the models."}
            </DialogDescription>
          </DialogHeader>
          <Refusal error={remove.error} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate(undefined)}
            >
              {remove.isPending ? "Deleting…" : "Delete it"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
