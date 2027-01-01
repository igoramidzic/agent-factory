import { ChevronRightIcon, QuoteIcon } from "lucide-react";
import { useState } from "react";
import { Panel, Section } from "@/components/page";
import { PARAGRAPH, Prose } from "@/components/prose";
import { State } from "@/components/state";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { characterOf, tallyOf, type Rated } from "@/lib/chat-evaluations/rated";
import { VERDICTS } from "@/lib/chat-evaluations/words";
import { cn } from "@/lib/utils";
import { GradeOverrule } from "./grade";
import { placeOf, type Shown, type Trial } from "./trial-parts";

/** What somebody has to look at comes first. */
const ORDER = ["missed", "unclear", "met"];

/** What the judge makes of the chat, a requirement at a time, and what the test saw by itself. */
export function Grades({
  trial,
  rated,
  shown,
  find,
  onGo,
}: {
  trial: Trial;
  rated: Rated[];
  shown: Shown | null;
  /** Where in the chat something was said. */
  find: (quote: string) => string | null;
  onGo: (shown: Shown) => void;
}) {
  const { expected, status } = trial;
  const over = status === "done" || status === "failed";
  // While it goes on, everything keeps its place.
  const requirements = over
    ? rated.toSorted((a, b) => ORDER.indexOf(a.verdict ?? "") - ORDER.indexOf(b.verdict ?? ""))
    : rated;
  const said = rated.filter(({ verdict }) => verdict).length;
  const character = characterOf(trial);
  const checks = trial.checks.toSorted(
    (a, b) => Number(a.problem === null) - Number(b.problem === null),
  );
  return (
    <>
      {rated.length > 0 && (
        <Section
          title={
            expected
              ? "What the judge said"
              : over
                ? "What the judge graded"
                : "What the judge grades"
          }
          description={
            said
              ? over
                ? tallyOf(rated)
                : `${said} of ${rated.length} graded`
              : "It begins once the chat is over."
          }
        >
          <Panel>
            {character && (
              <div className="grid gap-1 border-b px-4 py-2.5">
                <State word={character.word}>{character.word.label}</State>
                {character.word.tone === "bad" && (
                  <p className="pl-5.5 text-muted-foreground">
                    <Prose>{character.because}</Prose>
                  </p>
                )}
              </div>
            )}
            <ul className="divide-y">
              {requirements.map((one) => (
                <Requirement
                  key={one.text}
                  rated={one}
                  known={!!expected}
                  shown={shown?.id === one.text ? shown : null}
                  find={find}
                  onGo={onGo}
                />
              ))}
            </ul>
          </Panel>
        </Section>
      )}
      {checks.length > 0 && (
        <Section title={trial.grades.length ? "What the test saw by itself" : "What had to hold"}>
          <Panel>
            <ul className="divide-y">
              {checks.map(({ text, problem, strict }) => {
                const word = VERDICTS[problem === null ? "met" : "missed"];
                return (
                  <li key={text} className="grid gap-1 px-4 py-2.5">
                    <State word={word}>
                      <span className="sr-only">{word.label}: </span>
                      {text}
                      {strict && <span className="text-muted-foreground">, each time</span>}
                    </State>
                    {problem !== null && (
                      <p className="max-w-3xl pl-5.5 text-muted-foreground [overflow-wrap:anywhere]">
                        {problem}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </Panel>
        </Section>
      )}
    </>
  );
}

/** One requirement. What holds needs no more room than its line, until somebody wants to know why. */
function Requirement({
  rated: { text, quality, guide, verdict, word, because, quotes, grade },
  known,
  shown,
  find,
  onGo,
}: {
  rated: Rated;
  /** People graded this chat before, so there is nothing to decide. */
  known: boolean;
  shown: Shown | null;
  find: (quote: string) => string | null;
  onGo: (shown: Shown) => void;
}) {
  const [chosen, setChosen] = useState<{ open: boolean; after: Shown | null }>();
  const usual = known || !!shown || word.tone === "bad" || word.tone === "warn" || !!grade?.ruling;
  const open = chosen && (!shown || chosen.after === shown) ? chosen.open : usual;
  return (
    <li id={placeOf(text)} className={cn("scroll-m-24", shown && "bg-muted/60")}>
      <Collapsible open={open} onOpenChange={(open) => setChosen({ open, after: shown })}>
        <CollapsibleTrigger className="w-full items-start justify-between gap-2 px-4 py-2.5 hover:bg-muted/40">
          <span className="grid gap-0.5">
            <State
              key={word.label}
              word={{ ...word, text: undefined }}
              className="motion-safe:animate-reveal"
            >
              <span className={cn(verdict === null && "text-muted-foreground")}>{text}</span>
            </State>
            <span className="pl-5.5 text-muted-foreground">
              {[word.label, quality].filter(Boolean).join(" · ")}
            </span>
          </span>
          <ChevronRightIcon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 pr-4 pb-3 pl-9.5 leading-relaxed">
            {grade?.ruling && (
              <p>
                <span className="text-muted-foreground">
                  {grade.ruledBy ?? "Somebody"} graded it:{" "}
                </span>
                {VERDICTS[grade.ruling].label}
                {grade.ruledBecause && (
                  <>
                    . <Prose>{grade.ruledBecause}</Prose>
                  </>
                )}
              </p>
            )}
            {because && (
              <p>
                <span className="text-muted-foreground">
                  The judge
                  {grade?.ruling && ` said “${VERDICTS[grade.verdict].label.toLowerCase()}”`}:{" "}
                </span>
                <Prose>{because}</Prose>
              </p>
            )}
            {quotes.length > 0 && (
              <ul aria-label="What it goes by" className="grid gap-1.5">
                {quotes.map((quote) => (
                  <li key={quote}>
                    <Quote quote={quote} id={find(quote)} onGo={onGo} />
                  </li>
                ))}
              </ul>
            )}
            {guide && (
              <Collapsible defaultOpen={!because}>
                <CollapsibleTrigger className="w-fit items-center gap-1.5 text-muted-foreground hover:text-foreground">
                  <ChevronRightIcon
                    aria-hidden="true"
                    className="size-4 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
                  />
                  What the judge goes by
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <p className={cn(PARAGRAPH, "pt-1")}>{guide}</p>
                </CollapsibleContent>
              </Collapsible>
            )}
            {!because && !guide && (
              <p className="text-muted-foreground">The judge has not said anything about it yet.</p>
            )}
            {grade && !known && <GradeOverrule grade={grade} asked={false} />}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/** Words of the chat, which lead to where they were said. */
const Quote = ({
  quote,
  id,
  onGo,
}: {
  quote: string;
  id: string | null;
  onGo: (shown: Shown) => void;
}) => {
  const words = <span className="[overflow-wrap:anywhere]">“{quote}”</span>;
  if (!id) return <span className="text-muted-foreground">{words}</span>;
  return (
    <button
      type="button"
      title="Show it in the chat"
      onClick={() => onGo({ id, quote })}
      className="flex cursor-pointer items-start gap-1.5 text-left text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring"
    >
      <QuoteIcon aria-hidden="true" className="mt-1 size-3.5 shrink-0" />
      {words}
    </button>
  );
};
