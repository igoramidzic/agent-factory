import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CopyPlusIcon, PlayIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { ExperimentDetail } from "@af/admin-api";
import { LimitInput, limitOf, limitText } from "@/components/limit-input";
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
import { errorMessage, formatNumber, formatShort } from "@/lib/format";
import { to } from "@/lib/links";

type Detail = Json<ExperimentDetail>;

/** Everything that is shown of experiments can depend on what was changed. */
export function useChange<T>(change: (input: T) => Promise<unknown>, onDone?: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: () => onDone?.(),
    onSettled: () =>
      client.invalidateQueries({
        predicate: ({ queryKey: [path] }) => String(path).startsWith("/experiments"),
      }),
  });
}

const Refusal = ({ error }: { error: unknown }) =>
  error ? (
    <p role="alert" className="text-destructive">
      {errorMessage(error)}
    </p>
  ) : null;

/** What can be done with an experiment as a whole. */
export function ExperimentActions({ experiment }: { experiment: Detail }) {
  const { id, state, stopped } = experiment;
  const stop = useChange(() => post(`/experiments/${id}/stop`));
  return (
    <>
      {state === "running" ? (
        <>
          <Refusal error={stop.error} />
          <Button
            variant="outline"
            disabled={stop.isPending || !!stopped}
            onClick={() => stop.mutate(undefined)}
          >
            <SquareIcon />
            {stopped ? "Stopping…" : "Stop"}
          </Button>
        </>
      ) : (
        <Button variant="outline" asChild>
          <Link to={to.newExperiment({ like: id })}>
            <CopyPlusIcon />
            Start one like it
          </Link>
        </Button>
      )}
      <Delete experiment={experiment} />
    </>
  );
}

/** Lets what is left of an experiment run, and what failed once more. */
export function Continue({ experiment }: { experiment: Detail }) {
  const { id, stopped, tokenLimit, used, state } = experiment;
  const spent = stopped === "tokens" || (tokenLimit !== null && used >= tokenLimit);
  const [asking, setAsking] = useState(false);
  const [limit, setLimit] = useState("");
  const input = useId();
  const go = useChange(
    (tokenLimit: number | null) => post(`/experiments/${id}/continue`, { tokenLimit }),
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

function Delete({ experiment: { id, kind } }: { experiment: Detail }) {
  const [asking, setAsking] = useState(false);
  const navigate = useNavigate();
  const remove = useChange(
    () => post(`/experiments/${id}/delete`),
    () => void navigate(to.experiments()),
  );
  return (
    <>
      <Button
        variant="outline"
        size="icon"
        aria-label="Delete this experiment"
        title="Delete this experiment"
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
            <DialogTitle>Delete this experiment?</DialogTitle>
            <DialogDescription>
              {kind === "judges"
                ? "Its results are gone for good, and no longer count for how far these judges can be trusted."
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
