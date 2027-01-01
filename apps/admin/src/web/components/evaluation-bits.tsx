/** Parts that several pages about evaluations show. */

import type { ReactNode } from "react";
import { Link } from "react-router";
import type {
  Contender,
  EvaluationKind,
  EvaluationState,
  Runner,
  Score,
  Share,
  TrialStatus,
} from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { LINK, ROW_LINK } from "@/components/code";
import { Panel } from "@/components/page";
import { Prose } from "@/components/prose";
import { Ago } from "@/components/time";
import { useApi, type Json } from "@/lib/api";
import { formatNumber, formatShare } from "@/lib/format";
import { to } from "@/lib/links";
import { countsOf } from "@/lib/review-evaluations/results";
import { useVersionNames } from "@/lib/review-evaluations/versions";
import { EVALUATION_KINDS } from "@/lib/review-evaluations/words";
import { cn } from "@/lib/utils";

/** A model that takes part, with how much it thinks. */
export function ContenderName({
  contender: { model, effort },
  inUse,
  among = [],
}: {
  contender: Contender;
  /** The one that reviews real requests. */
  inUse?: Contender | null;
  /** The others beside it. */
  among?: Contender[];
}) {
  const used = inUse?.model === model && (inUse.effort === effort || !effort);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <Model model={model} among={among.map(({ model }) => model)} />
      {(effort || used) && (
        <span className="whitespace-nowrap text-muted-foreground">
          {[effort, used && "in use"].filter(Boolean).join(", ")}
        </span>
      )}
    </span>
  );
}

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

/** What a model was told, by the day on which that was new. */
export function InstructionsLink({
  version,
  row,
  exact,
}: {
  version: string;
  row?: boolean;
  /** Shows its ID as well. */
  exact?: boolean;
}) {
  const nameOf = useVersionNames();
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <Link
        to={to.instructionsVersion(version)}
        title={version}
        data-row={row || undefined}
        className={cn("whitespace-nowrap", row ? cn("font-medium", ROW_LINK) : LINK)}
      >
        {nameOf ? nameOf(version) : "…"}
      </Link>
      {exact && <VersionId>{version}</VersionId>}
    </span>
  );
}

/** Changes with anything that a model is told and given. */
export const VersionId = ({ children }: { children: string }) => (
  <span className="font-mono text-[0.8125rem] text-muted-foreground">{children}</span>
);

/** What the author of a change says of it, and what is not so. */
export const Promised = ({ children }: { children: string }) => (
  <p className="max-w-3xl border-l-2 pl-3 leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
    The author wrote: “<Prose>{children}</Prose>”
  </p>
);

export const SCORE_TEXT =
  "100 means that it found every planted bug and raised no false alarm. Missing a bug and raising a false alarm lower it alike. The bar is the range in which the score would lie on other pull requests of this kind, 19 times out of 20.";

/** A score from 0 to 100, with the range in which it could lie. */
export function ScoreBar({ score }: { score: Json<Score> | null }) {
  if (!score) return <span className="text-muted-foreground">None yet</span>;
  const [value, low, high] = [score.value, score.low, score.high].map(Math.round);
  return (
    <span className="flex items-center gap-3">
      <span className="w-7 text-right text-sm font-semibold tabular-nums">{value}</span>
      <span title={`Between ${low} and ${high}`} className="relative h-4 w-28 sm:w-40">
        <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px bg-border" />
        <span
          aria-hidden="true"
          className="absolute top-1/2 h-1 -translate-y-1/2 bg-chart-3"
          style={{ left: `${low}%`, right: `${100 - high!}%` }}
        />
        <span
          aria-hidden="true"
          className="absolute top-1/2 size-2 -translate-1/2 bg-chart-1 ring-2 ring-card"
          style={{ left: `${value}%` }}
        />
        <span className="sr-only">
          between {low} and {high}
        </span>
      </span>
    </span>
  );
}

/** The score of one evaluation, large and on its scale, with the range in which it could lie. */
export const ScorePanel = ({ score }: { score: Json<Score> }) => (
  <RangePanel label="Score" unit=" of 100" score={score}>
    {(low, high) =>
      `100 means every planted bug found and no false alarm. On other pull requests like these, it would mostly lie between ${low} and ${high}.`
    }
  </RangePanel>
);

/** One number from 0 to 100 that an evaluation is about, and what it means. */
export function RangePanel({
  label,
  unit,
  score,
  children: say,
}: {
  label: string;
  /** What stands behind the number. */
  unit: string;
  score: Json<Score>;
  children: (low: number, high: number) => string;
}) {
  const [value, low, high] = [score.value, score.low, score.high].map(Math.round) as [
    number,
    number,
    number,
  ];
  return (
    <Panel className="flex flex-wrap items-center gap-x-10 gap-y-4 p-4 md:px-6 md:py-5">
      <dl>
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="whitespace-nowrap tabular-nums">
          <span className="text-5xl font-semibold tracking-tight">{value}</span>
          <span className="text-xl text-muted-foreground">{unit}</span>
        </dd>
      </dl>
      <div className="grid min-w-60 flex-1 gap-3">
        <div aria-hidden="true" className="grid gap-1.5">
          <div className="h-4 bg-muted">
            <div className="h-full bg-chart-1" style={{ width: `${value}%` }} />
          </div>
          <div className="relative h-2">
            <div
              className="absolute h-full border-x border-t border-muted-foreground"
              style={{ left: `${low}%`, right: `${100 - high}%` }}
            />
          </div>
        </div>
        <p className="max-w-3xl leading-relaxed text-muted-foreground">{say(low, high)}</p>
      </div>
    </Panel>
  );
}

/** "28 of 33", and how much that is. */
export const ShareOf = ({ share: { count, of } }: { share: Share }) =>
  of ? (
    <span className="whitespace-nowrap">
      {formatShare(count, of)}{" "}
      <span className="text-muted-foreground">
        {formatNumber(count)} of {formatNumber(of)}
      </span>
    </span>
  ) : (
    <span className="text-muted-foreground">–</span>
  );

/** The further from the background, the more of it. What is written on it can be read on each. */
export function shadeOf({ count, of }: Share): string {
  const share = of ? count / of : 0;
  if (share >= 1) return "bg-foreground/[0.88] text-background";
  if (share > 2 / 3) return "bg-foreground/40";
  if (share > 1 / 3) return "bg-foreground/[0.22]";
  return share ? "bg-foreground/10" : "";
}

/** How many false alarms there are to a review. */
export const formatRate = (value: number) => formatNumber(Number(value.toFixed(value < 1 ? 2 : 1)));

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

/** What is wrong with whoever runs evaluations. `said`: the end of its log. */
export function RunnerPanel({
  title,
  text,
  said,
}: {
  title: ReactNode;
  text: ReactNode;
  said: string[];
}) {
  return (
    <Panel className="grid gap-3 border-l-2 border-warning p-4 max-md:[border-inline:0]">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="max-w-3xl leading-relaxed text-muted-foreground">{text}</p>
      </div>
      {said.length > 0 && (
        <pre className="max-h-48 overflow-auto bg-muted/50 p-3 font-mono text-[0.8125rem] whitespace-pre-wrap [overflow-wrap:anywhere]">
          {said.join("\n")}
        </pre>
      )}
    </Panel>
  );
}
