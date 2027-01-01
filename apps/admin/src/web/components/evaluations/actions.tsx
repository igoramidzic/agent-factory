/** What people do to an evaluation, whichever of the two evaluators ran it. */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CopyPlusIcon, FileTextIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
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
import { post } from "@/lib/api";

/** Where an evaluator has its evaluations. */
export type EvaluationsPath = "/evaluations" | "/chat-evaluations";

/** Everything that is shown of an evaluator's evaluations can depend on what was changed. */
export function useChange<T = void>(
  path: EvaluationsPath,
  change: (input: T) => Promise<unknown>,
  onDone?: () => void,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: () => onDone?.(),
    onSettled: () =>
      client.invalidateQueries({
        predicate: ({ queryKey: [key] }) => String(key).startsWith(path),
      }),
  });
}

/** Nothing is lost by it: what is left can go on later. */
export function StopButton({
  path,
  evaluation: { id, stopped },
}: {
  path: EvaluationsPath;
  evaluation: { id: string; stopped: string | null };
}) {
  const stop = useChange(path, () => post(`${path}/${id}/stop`));
  return (
    // It can lie above a row that is a link as a whole.
    <span className="relative z-10 flex flex-wrap items-center gap-2">
      <Refusal error={stop.error} />
      <Button
        variant="outline"
        disabled={stop.isPending || !!stopped}
        onClick={() => stop.mutate()}
      >
        <SquareIcon />
        {stopped ? "Stopping…" : "Stop"}
      </Button>
    </span>
  );
}

export const ReportButton = ({ to, main = false }: { to: string; main?: boolean }) => (
  <Button variant={main ? "default" : "outline"} asChild>
    <Link to={to}>
      <FileTextIcon />
      Report
    </Link>
  </Button>
);

/** What can be done with an evaluation as a whole. */
export const EvaluationActions = ({
  path,
  evaluation,
  again,
  list,
  lost,
}: {
  path: EvaluationsPath;
  evaluation: { id: string; state: string; stopped: string | null };
  /** The form for one like it. */
  again: string;
  /** Where to go once it is deleted. */
  list: string;
  /** What is gone with it. */
  lost: string;
}) => (
  <>
    {evaluation.state === "running" ? (
      <StopButton path={path} evaluation={evaluation} />
    ) : (
      <Button variant="outline" asChild>
        <Link to={again}>
          <CopyPlusIcon />
          Start one like it
        </Link>
      </Button>
    )}
    <DeleteButton path={path} id={evaluation.id} list={list} lost={lost} />
  </>
);

function DeleteButton({
  path,
  id,
  list,
  lost,
}: {
  path: EvaluationsPath;
  id: string;
  list: string;
  lost: string;
}) {
  const [asking, setAsking] = useState(false);
  const navigate = useNavigate();
  const remove = useChange(
    path,
    () => post(`${path}/${id}/delete`),
    () => void navigate(list),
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
            <DialogDescription>{lost}</DialogDescription>
          </DialogHeader>
          <Refusal error={remove.error} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? "Deleting…" : "Delete it"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
