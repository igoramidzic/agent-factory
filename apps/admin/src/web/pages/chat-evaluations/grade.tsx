import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { ChatGrade, ChatRuling } from "@af/admin-api";
import { PARAGRAPH, Prose } from "@/components/prose";
import { Refusal } from "@/components/refusal";
import { State } from "@/components/state";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/textarea";
import { post, type Json } from "@/lib/api";
import { VERDICTS } from "@/lib/chat-evaluations/words";
import { useChange } from "./frame";

type Grade = Json<ChatGrade>;

/** What the judge made of one requirement, what it goes by, and what a person says to that. */
export function GradeCard({
  grade,
  guide,
  asked = false,
  known = false,
  children,
}: {
  grade: Grade;
  /** What the judge was told on top. */
  guide: string | null;
  /** A person should say something about it, if only that the judge is right. */
  asked?: boolean;
  /** People graded this chat before, so there is nothing to decide. */
  known?: boolean;
  /** Where it is from, on a page with more than one chat. */
  children?: ReactNode;
}) {
  const { requirement, verdict, because, quotes, ruling, ruledBecause, ruledBy } = grade;
  return (
    <li className="grid gap-2 px-4 py-4">
      <State word={VERDICTS[ruling ?? verdict]} />
      <h3 className="font-medium [overflow-wrap:anywhere]">{requirement}</h3>
      {children && <p className="text-muted-foreground">{children}</p>}
      <div className="grid max-w-3xl gap-2 border-l-2 pl-3 leading-relaxed">
        {ruling && (
          <p>
            <span className="text-muted-foreground">{ruledBy ?? "Somebody"} graded it: </span>
            {VERDICTS[ruling].label}
            {ruledBecause && (
              <>
                . <Prose>{ruledBecause}</Prose>
              </>
            )}
          </p>
        )}
        <p>
          <span className="text-muted-foreground">
            The judge{ruling && ` said “${VERDICTS[verdict].label.toLowerCase()}”`}:{" "}
          </span>
          <Prose>{because}</Prose>
        </p>
        {quotes.length > 0 && (
          <ul aria-label="What it goes by" className="grid gap-1">
            {quotes.map((quote) => (
              <li key={quote} className="text-muted-foreground [overflow-wrap:anywhere]">
                “{quote}”
              </li>
            ))}
          </ul>
        )}
      </div>
      {guide && (
        <Collapsible>
          <CollapsibleTrigger className="w-fit items-center gap-1.5 text-muted-foreground hover:text-foreground">
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
            />
            What the judge goes by
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className={`${PARAGRAPH} pt-1`}>{guide}</p>
          </CollapsibleContent>
        </Collapsible>
      )}
      {!known && <Overrule grade={grade} asked={asked} />}
    </li>
  );
}

const CHOICES: { value: ChatRuling; label: string }[] = [
  { value: "met", label: "It holds." },
  { value: "missed", label: "It does not hold." },
];

/** What a person says of a requirement counts in place of the judge's grade. */
export function Overrule({
  grade: { id, verdict, ruling, ruledBecause },
  asked,
}: {
  grade: Grade;
  asked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<ChatRuling>();
  const [because, setBecause] = useState("");
  const group = useId();
  const rule = useChange<{ verdict: ChatRuling | null; because: string }>(
    (body) => post(`/chat-evaluations/grades/${id}`, body),
    () => setOpen(false),
  );
  const begin = () => {
    rule.reset();
    setChosen(ruling ?? undefined);
    setBecause(ruledBecause ?? "");
    setOpen(true);
  };
  if (!open)
    return (
      <div className="flex flex-wrap items-center gap-2">
        {asked && !ruling && verdict !== "unclear" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={rule.isPending}
            onClick={() => rule.mutate({ verdict, because: "" })}
          >
            <CheckIcon />
            The judge is right
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" onClick={begin}>
          {ruling ? "Change the grade" : verdict === "unclear" ? "Grade it" : "Correct the grade"}
        </Button>
        {ruling && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={rule.isPending}
            onClick={() => rule.mutate({ verdict: null, because: "" })}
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
        if (chosen) rule.mutate({ verdict: chosen, because });
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="sr-only">Whether it holds</legend>
        {CHOICES.map(({ value, label }) => (
          <label key={value} className="flex cursor-pointer items-start gap-2.5">
            <input
              type="radio"
              name={group}
              className="mt-0.5 size-4 shrink-0 accent-foreground"
              checked={chosen === value}
              onChange={() => setChosen(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-1.5">
        <label htmlFor={`${group}-because`}>
          Why <span className="text-muted-foreground">(for whoever reads it later)</span>
        </label>
        <Textarea
          id={`${group}-because`}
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
