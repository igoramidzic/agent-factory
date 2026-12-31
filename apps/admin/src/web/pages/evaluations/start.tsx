import { PlayIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Contender, Setup } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { Cost } from "@/components/cost";
import { InstructionsLink, useRunner } from "@/components/evaluation-bits";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";
import type { Json } from "@/lib/api";
import { allOf, calledAlone, estimate } from "@/lib/evaluations";
import { count, formatMinutes, formatNumber, formatShort } from "@/lib/format";

/** What is chosen in the form. */
export interface Chosen {
  /** Null: nobody has chosen one yet. */
  contender: Contender | null;
  cases: string[];
  repeats: number;
  /** Null: the model is tried as a judge itself. */
  judge: string | null;
  tokenLimit: number | null;
}

/**
 * What is about to start, and the button that starts it. It stays in view: beside the choices where
 * there is room for it, and above them elsewhere.
 */
export function Start({
  setup,
  chosen,
  missing,
  pending,
  error,
}: {
  setup: Json<Setup>;
  chosen: Chosen;
  /** Why it cannot start like this. */
  missing: string | undefined;
  pending: boolean;
  error: Error | null;
}) {
  const { contender, cases, repeats, judge, tokenLimit } = chosen;
  const trials = cases.length * repeats;
  return (
    <aside
      aria-label="This evaluation"
      className="sticky top-0 z-10 -mx-4 lg:top-11 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y-2 border-foreground bg-card px-4 py-3 max-xl:order-first md:-mx-8 md:px-8 xl:top-17 xl:mx-0 xl:grid xl:grid-cols-[minmax(0,1fr)] xl:gap-5 xl:border-2 xl:p-5"
    >
      <div role="status" className="grid min-w-0 flex-1 gap-0.5 xl:gap-1.5">
        {missing ? (
          <p className="text-sm font-medium">{missing}</p>
        ) : (
          <>
            <p className="text-lg font-semibold tracking-tight tabular-nums xl:text-3xl">
              {count(trials, judge ? "review" : "grading")}
            </p>
            <p className="text-muted-foreground">
              {contender && calledAlone(contender)} on {count(cases.length, "pull request")}
              {repeats > 1 && `, ${repeats} times each`}
            </p>
            {contender && <Takes setup={setup} contender={contender} chosen={chosen} />}
          </>
        )}
      </div>
      <dl className="grid gap-1.5 border-t pt-4 max-xl:hidden">
        {judge && setup.instructions && (
          <Line label="Instructions">
            <InstructionsLink version={setup.instructions.version} />
            {!setup.instructions.evaluations && (
              <span className="block text-warning">not tried yet</span>
            )}
          </Line>
        )}
        {judge && <Line label="Judge">{modelName(judge)}</Line>}
        <Line label="Token limit">
          {tokenLimit === null ? "None" : `${formatShort(tokenLimit)} tokens`}
        </Line>
      </dl>
      <Button
        type="submit"
        size="lg"
        disabled={!!missing || pending}
        className="h-10 px-5 text-sm xl:h-11"
      >
        <PlayIcon />
        {pending ? "Starting…" : "Start"}
      </Button>
      <Refusal error={error} className="max-xl:w-full" />
    </aside>
  );
}

/**
 * What it will take, if earlier trials tell that for all of it. What only a part takes is not shown,
 * because it reads like the price of the whole evaluation.
 */
function Takes({
  setup,
  contender,
  chosen,
}: {
  setup: Json<Setup>;
  contender: Contender;
  chosen: Chosen;
}) {
  const { data: runner } = useRunner();
  const { cases, repeats, judge, tokenLimit } = chosen;
  const { tokens, judgeTokens, milliseconds, unknown } = estimate(setup.usual, {
    contender,
    cases,
    repeats,
    atOnce: runner?.atOnce ?? 1,
  });
  const used = allOf(tokens) + allOf(judgeTokens);
  const untried = unknown / repeats;
  return (
    <p className="text-muted-foreground">
      {untried > 0 ? (
        <>
          Its cost and time are not known yet
          <span className="max-sm:hidden">
            , because{" "}
            {untried === cases.length
              ? "none of its pull requests was tried before"
              : `${formatNumber(untried)} of its ${count(cases.length, "pull request")} ${untried === 1 ? "was" : "were"} never tried before`}
          </span>
          .
        </>
      ) : (
        <>
          About {formatShort(used)} tokens, or{" "}
          <Cost
            kind={judge ? "reviews" : "judges"}
            model={contender.model}
            judge={judge}
            tokens={tokens}
            judgeTokens={judgeTokens}
          />
          , and {formatMinutes(milliseconds)}.
        </>
      )}
      {tokenLimit !== null &&
        used > tokenLimit &&
        " It needs more tokens than its limit, so it will stop early."}
    </p>
  );
}

const Line = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="min-w-0 text-right font-medium [overflow-wrap:anywhere] tabular-nums">
      {children}
    </dd>
  </div>
);
