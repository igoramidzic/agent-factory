import { PlayIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Contender, Setup } from "@af/admin-api";
import { InstructionsLink, useRunner } from "@/components/evaluation-bits";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";
import type { Json } from "@/lib/api";
import { estimate, shortName } from "@/lib/evaluations";
import { count, formatMinutes, formatNumber, formatShort } from "@/lib/format";

/** What is chosen in the form. */
export interface Chosen {
  models: Contender[];
  cases: string[];
  repeats: number;
  /** Null: the models are tried as judges themselves. */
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
  const { models, cases, repeats, judge, tokenLimit } = chosen;
  const trials = models.length * cases.length * repeats;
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
              {count(models.length, "model")} on {count(cases.length, "pull request")}
              {repeats > 1 && `, ${repeats} times each`}
            </p>
            <Takes setup={setup} chosen={chosen} />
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
        {judge && (
          <Line label="Judge">
            {shortName(judge)}
            {models.some(({ model }) => model === judge) && (
              <span className="block text-warning">grades itself, too</span>
            )}
          </Line>
        )}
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

/** What it will take, as far as earlier trials tell. */
function Takes({ setup, chosen }: { setup: Json<Setup>; chosen: Chosen }) {
  const { data: runner } = useRunner();
  const { models, cases, repeats, tokenLimit } = chosen;
  const all = models.length * cases.length * repeats;
  const { tokens, milliseconds, unknown } = estimate(setup.usual, {
    models,
    cases,
    repeats,
    atOnce: runner?.atOnce ?? 1,
  });
  return (
    <p className="text-muted-foreground">
      {unknown === all ? (
        <>
          How many tokens it takes is not known yet
          <span className="max-sm:hidden">, because none of these was tried before</span>.
        </>
      ) : (
        `About ${formatShort(tokens)} tokens and ${formatMinutes(milliseconds)}${
          unknown ? ` for ${formatNumber(all - unknown)} of them. The others are new` : ""
        }.`
      )}
      {tokenLimit !== null &&
        tokens > tokenLimit &&
        " That is more than its limit, so it will stop early."}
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
