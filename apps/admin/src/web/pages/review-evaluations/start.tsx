import type { Contender, Setup } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { Cost } from "@/components/evaluations/cost";
import { StartBox, StartLine } from "@/components/evaluations/start-box";
import type { Json } from "@/lib/api";
import { count, formatMinutes, formatNumber, formatShort } from "@/lib/format";
import { estimate } from "@/lib/review-evaluations/estimate";
import { calledAlone } from "@/lib/review-evaluations/names";
import { allOf } from "@/lib/review-evaluations/results";
import { useRunner } from "./frame";
import { InstructionsLink } from "./names";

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

/** What is about to start, and the button that starts it. */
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
    <StartBox
      label="This evaluation"
      size={count(trials, judge ? "review" : "grading")}
      missing={missing}
      pending={pending}
      error={error}
      lines={
        <>
          {judge && setup.instructions && (
            <StartLine label="Instructions">
              <InstructionsLink version={setup.instructions.version} />
              {!setup.instructions.evaluations && (
                <span className="block text-warning">not tried yet</span>
              )}
            </StartLine>
          )}
          {judge && <StartLine label="Judge">{modelName(judge)}</StartLine>}
          <StartLine label="Token limit">
            {tokenLimit === null ? "None" : `${formatShort(tokenLimit)} tokens`}
          </StartLine>
        </>
      }
    >
      <p className="text-muted-foreground">
        {contender && calledAlone(contender)} on {count(cases.length, "pull request")}
        {repeats > 1 && `, ${repeats} times each`}
      </p>
      {contender && <Takes setup={setup} contender={contender} chosen={chosen} />}
    </StartBox>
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
