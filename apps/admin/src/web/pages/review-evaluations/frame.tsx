/** What several pages about the evaluations of auto review show. */

import type { EvaluationKind, EvaluationState, Runner, TrialStatus } from "@af/admin-api";
import { RunnerPanel } from "@/components/evaluations/runner-panel";
import { Prose } from "@/components/prose";
import { Ago } from "@/components/time";
import { useApi } from "@/lib/api";
import { to } from "@/lib/links";
import { countsOf } from "@/lib/review-evaluations/results";
import { EVALUATION_KINDS } from "@/lib/review-evaluations/words";
import { cn } from "@/lib/utils";

/** Whether a model is tried as a reviewer or as a judge, beside the name of its evaluation. */
export function KindLabel({ kind }: { kind: EvaluationKind }) {
  const { label, icon: Icon } = EVALUATION_KINDS[kind];
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-[0.75rem] font-normal whitespace-nowrap text-muted-foreground">
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {label}
    </span>
  );
}

/** What the author of a change says of it, and what is not so. */
export const Promised = ({ children }: { children: string }) => (
  <p className="max-w-3xl border-l-2 pl-3 leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
    The author wrote: “<Prose>{children}</Prose>”
  </p>
);

/** How far an evaluation has come. What runs now is paler than what is over. */
export function Progress({
  trials,
  state,
  label,
  className,
}: {
  trials: Record<TrialStatus, number>;
  state: EvaluationState;
  /** For a screen reader. */
  label: string;
  className?: string;
}) {
  const { over, all } = countsOf(trials);
  const share = (some: number) => `${all ? (some / all) * 100 : 0}%`;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuenow={over}
      aria-valuemax={all}
      className={cn("flex h-1.5 bg-foreground/10", className)}
    >
      <div
        className={cn("h-full", state === "running" ? "bg-info" : "bg-chart-2")}
        style={{ width: share(over) }}
      />
      {state === "running" && trials.running > 0 && (
        <div
          className="h-full animate-breathe bg-info/40 motion-reduce:animate-none"
          style={{ width: share(trials.running) }}
        />
      )}
    </div>
  );
}

export const useRunner = () => useApi<Runner>("/evaluations/runner", {}, { every: 10_000 });

/** The name of a setting, in a sentence. */
export const Setting = ({ children }: { children: string }) => (
  <code className="bg-muted px-1 font-mono text-[0.8125rem] [overflow-wrap:anywhere]">
    {children}
  </code>
);

/** Why nothing that is started here would run, and what to do about it. */
export function RunnerNotice() {
  const { data: runner } = useRunner();
  if (!runner || runner.state === "ready") return null;
  const { state, seenAt, said } = runner;
  const [title, text] = {
    off: [
      "Auto review runs no evaluations here",
      <>
        Set <Setting>AF_AUTO_REVIEW_EVALUATIONS</Setting> to how many reviews it may run for them at
        once, such as 4, and deploy it again. They use as many tokens as real reviews.
      </>,
    ],
    new: [
      "Auto review does not know evaluations yet",
      "Deploy the version of auto review that belongs to this admin app. It makes the tables for them when it starts.",
    ],
    gone: [
      "Auto review is not running",
      <>
        It said something last <Ago at={seenAt} />. What is started here waits for it, and goes on
        by itself.
      </>,
    ],
    broken: [
      "The last evaluation ended with an error",
      "The process that runs them on this machine has ended. This is what it said last. To try again, let an evaluation go on or start one.",
    ],
  }[state];
  return <RunnerPanel title={title} text={text} said={said} />;
}
