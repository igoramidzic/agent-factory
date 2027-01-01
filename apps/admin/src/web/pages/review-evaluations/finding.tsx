import { useState, type ReactNode } from "react";
import type { Ruling, TestedBug, TrialFinding, Verdict } from "@af/admin-api";
import { GradeChoice, Overrule } from "@/components/evaluations/overrule";
import { PARAGRAPH, Prose } from "@/components/prose";
import { SeverityMark } from "@/components/review-bits";
import { State } from "@/components/state";
import { Ago } from "@/components/time";
import { Checkbox } from "@/components/ui/checkbox";
import { Written } from "@/components/written";
import type { Json } from "@/lib/api";
import { VERDICT_WORDS } from "@/lib/review-evaluations/words";

type Finding = Json<TrialFinding>;
type Bug = Pick<TestedBug, "id" | "title">;

/** What a model found in a test, what the judge made of it, and what a person says to that. */
export function GradedFindingCard({
  finding,
  planted,
  asked = false,
  children,
}: {
  finding: Finding;
  /** The bugs that are in the change. */
  planted: Bug[];
  /** A person should say something about it, if only that the judge is right. */
  asked?: boolean;
  /** Where it was found, on a page with more than one review. */
  children?: ReactNode;
}) {
  const { id, severity, title, problem, fix, path, line, verdict, bugs, judged, ruling, known } =
    finding;
  const named = (ids: string[]) =>
    ids.map((bug) => planted.find(({ id }) => id === bug)?.title ?? bug);
  return (
    <li id={`finding-${id}`} className="grid scroll-mt-4 gap-2 px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {verdict && <State word={VERDICT_WORDS[verdict]} />}
        {severity && <SeverityMark severity={severity} />}
      </div>
      <h3 className="font-medium [overflow-wrap:anywhere]">
        <Prose>{title}</Prose>
      </h3>
      <p className="text-muted-foreground">
        <Written>{`${path}:${line}`}</Written>
        {children}
      </p>
      <p className={PARAGRAPH}>
        <Prose>{problem}</Prose>
      </p>
      {fix && (
        <p className={PARAGRAPH}>
          <span className="text-muted-foreground">What to do: </span>
          <Prose>{fix}</Prose>
        </p>
      )}
      <div className="grid max-w-3xl gap-2 border-l-2 pl-3 leading-relaxed">
        {ruling && (
          <p>
            <span className="text-muted-foreground">
              {ruling.by ?? "Somebody"} graded it <Ago at={ruling.at} />:{" "}
            </span>
            {verdict && VERDICT_WORDS[verdict].label}
            {verdict === "found" && ` (${named(bugs).join("; ")})`}
            {ruling.because && (
              <>
                . <Prose>{ruling.because}</Prose>
              </>
            )}
          </p>
        )}
        {judged && (
          <p>
            <span className="text-muted-foreground">
              The judge{ruling && ` said “${VERDICT_WORDS[judged.verdict].label.toLowerCase()}”`}
              :{" "}
            </span>
            <Prose>{judged.because}</Prose>
            {!ruling && judged.verdict === "found" && (
              <span className="block text-muted-foreground">
                It reports: <Prose>{named(judged.bugs).join("; ")}</Prose>
              </span>
            )}
          </p>
        )}
        {known && (
          <p>
            <span className="text-muted-foreground">What is known: </span>
            {known.bug ? (
              <>
                it reports <Prose>{named([known.bug])[0]!}</Prose>
              </>
            ) : (
              <>
                it is wrong. <Prose>{known.because ?? ""}</Prose>
              </>
            )}
          </p>
        )}
      </div>
      {judged && !known && <FindingOverrule finding={finding} planted={planted} asked={asked} />}
    </li>
  );
}

const CHOICES: { value: Ruling; label: string; text: string }[] = [
  { value: "found", label: "It reports a planted bug.", text: "It counts as found." },
  {
    value: "real",
    label: "It is right about something else.",
    text: "It neither helps nor harms the score.",
  },
  { value: "false", label: "It is wrong.", text: "It counts as a false alarm." },
];

/** What a person says of a finding counts in place of the judge's grade. */
function FindingOverrule({
  finding: { id, verdict, bugs, judged, ruling },
  planted,
  asked,
}: {
  finding: Finding;
  planted: Bug[];
  asked: boolean;
}) {
  const [chosen, setChosen] = useState<Ruling>();
  const [reported, setReported] = useState<string[]>([]);
  const grade = (verdict: Verdict | null, bugs: string[] = []) => ({ verdict, bugs });
  const ready = chosen && (chosen !== "found" || reported.length > 0);
  return (
    <Overrule
      path="/evaluations"
      graded={`findings/${id}`}
      legend="What it is"
      unsure={verdict === "unclear"}
      ruling={ruling}
      judged={
        asked && judged && judged.verdict !== "unclear" ? grade(judged.verdict, judged.bugs) : null
      }
      none={grade(null)}
      chosen={ready ? grade(chosen, chosen === "found" ? reported : []) : undefined}
      onBegin={() => {
        setChosen(verdict === "unclear" ? undefined : (verdict ?? undefined));
        // With one bug there is nothing to choose from.
        setReported(planted.length === 1 ? [planted[0]!.id] : bugs);
      }}
    >
      {(name) =>
        CHOICES.filter(({ value }) => value !== "found" || planted.length).map(
          ({ value, label, text }) => (
            <div key={value} className="grid gap-1.5">
              <GradeChoice name={name} checked={chosen === value} onChoose={() => setChosen(value)}>
                {label} <span className="text-muted-foreground">{text}</span>
              </GradeChoice>
              {value === "found" && chosen === "found" && planted.length > 1 && (
                <ul className="grid gap-1.5 pl-6.5">
                  {planted.map((bug) => (
                    <li key={bug.id}>
                      <label className="flex cursor-pointer items-start gap-2.5">
                        <Checkbox
                          className="mt-0.5"
                          checked={reported.includes(bug.id)}
                          onCheckedChange={(on) =>
                            setReported((before) => [
                              ...before.filter((one) => one !== bug.id),
                              ...(on === true ? [bug.id] : []),
                            ])
                          }
                        />
                        <Prose>{bug.title}</Prose>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ),
        )
      }
    </Overrule>
  );
}
