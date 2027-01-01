/** What a person says of something that a judge graded. It counts in place of the judge's grade. */

import { CheckIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { post } from "@/lib/api";
import { useChange, type EvaluationsPath } from "./actions";

export function Overrule<Grade extends object>({
  path,
  graded,
  legend,
  unsure,
  ruling,
  judged,
  none,
  chosen,
  onBegin,
  children,
}: {
  path: EvaluationsPath;
  /** What is graded, below that address. */
  graded: string;
  /** What there is to choose, for a screen reader. */
  legend: string;
  /** Nobody could tell so far. */
  unsure: boolean;
  /** What a person has said before. */
  ruling: { because: string | null } | null;
  /** The judge's grade, where somebody should say whether it is right. Null: it has none to agree with. */
  judged: Grade | null;
  /** With this one, the judge's counts again. */
  none: Grade;
  /** Undefined: what is chosen so far is no grade yet. */
  chosen: Grade | undefined;
  /** Chooses what counts now. */
  onBegin: () => void;
  /** The choices. `name`: of their group. */
  children: (name: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [because, setBecause] = useState("");
  const id = useId();
  const rule = useChange<Grade & { because: string }>(
    path,
    (body) => post(`${path}/${graded}`, body),
    () => setOpen(false),
  );
  const begin = () => {
    rule.reset();
    onBegin();
    setBecause(ruling?.because ?? "");
    setOpen(true);
  };
  if (!open)
    return (
      <div className="flex flex-wrap items-center gap-2">
        {judged && !ruling && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={rule.isPending}
            onClick={() => rule.mutate({ ...judged, because: "" })}
          >
            <CheckIcon />
            The judge is right
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" onClick={begin}>
          {ruling ? "Change the grade" : unsure ? "Grade it" : "Correct the grade"}
        </Button>
        {ruling && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={rule.isPending}
            onClick={() => rule.mutate({ ...none, because: "" })}
          >
            Go by the judge again
          </Button>
        )}
        <Refusal error={rule.error} />
      </div>
    );
  return (
    <form
      className="grid max-w-3xl gap-3 border bg-muted/30 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen) rule.mutate({ ...chosen, because });
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="sr-only">{legend}</legend>
        {children(id)}
      </fieldset>
      <div className="grid gap-1.5">
        <label htmlFor={`${id}-because`}>
          Why <span className="text-muted-foreground">(for whoever reads it later)</span>
        </label>
        <Textarea
          id={`${id}-because`}
          maxLength={2000}
          className="bg-card"
          value={because}
          onChange={(event) => setBecause(event.target.value)}
        />
      </div>
      <Refusal error={rule.error} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!chosen || rule.isPending}>
          {rule.isPending ? "Saving…" : "Save"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export const GradeChoice = ({
  name,
  checked,
  onChoose,
  children,
}: {
  name: string;
  checked: boolean;
  onChoose: () => void;
  children: ReactNode;
}) => (
  <label className="flex cursor-pointer items-start gap-2.5">
    <input
      type="radio"
      name={name}
      className="mt-0.5 size-4 shrink-0 accent-foreground"
      checked={checked}
      onChange={onChoose}
    />
    <span>{children}</span>
  </label>
);
