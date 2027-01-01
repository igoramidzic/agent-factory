import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ChatGrade, ChatRuling, ChatVerdict } from "@af/admin-api";
import { GradeChoice, Overrule } from "@/components/evaluations/overrule";
import { PARAGRAPH, Prose } from "@/components/prose";
import { State } from "@/components/state";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { Json } from "@/lib/api";
import { VERDICTS } from "@/lib/chat-evaluations/words";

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
      {!known && <GradeOverrule grade={grade} asked={asked} />}
    </li>
  );
}

const CHOICES: { value: ChatRuling; label: string }[] = [
  { value: "met", label: "It holds." },
  { value: "missed", label: "It does not hold." },
];

/** What a person says of a requirement counts in place of the judge's grade. */
export function GradeOverrule({
  grade: { id, verdict, ruling, ruledBecause },
  asked,
}: {
  grade: Grade;
  asked: boolean;
}) {
  const [chosen, setChosen] = useState<ChatRuling>();
  return (
    <Overrule<{ verdict: ChatVerdict | null }>
      path="/chat-evaluations"
      graded={`grades/${id}`}
      legend="Whether it holds"
      unsure={verdict === "unclear"}
      ruling={ruling && { because: ruledBecause }}
      judged={asked && verdict !== "unclear" ? { verdict } : null}
      none={{ verdict: null }}
      chosen={chosen && { verdict: chosen }}
      onBegin={() => setChosen(ruling ?? undefined)}
    >
      {(name) =>
        CHOICES.map(({ value, label }) => (
          <GradeChoice
            key={value}
            name={name}
            checked={chosen === value}
            onChoose={() => setChosen(value)}
          >
            {label}
          </GradeChoice>
        ))
      }
    </Overrule>
  );
}
