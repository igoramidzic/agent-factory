/** Parts of auto review that several pages show. */

import { ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type {
  ReviewDetail,
  ReviewReason,
  ReviewService,
  SeverityCounts,
  Severity,
} from "@af/admin-api";
import { CommandLine } from "@/components/command-line";
import { Panel } from "@/components/page";
import { Hint } from "@/components/state";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { Written } from "@/components/written";
import type { Json } from "@/lib/api";
import { glyphOf, mostGiven, spokenOf } from "@/lib/feedback";
import { count, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { OMITTED, REASONS, SEVERITY_WORDS } from "@/lib/words";

/** Bars, as with the strength of a signal: more of them for a graver finding. */
export function SeverityMark({
  severity,
  children,
}: {
  severity: Severity;
  /** In place of the word. */
  children?: ReactNode;
}) {
  const { label, text } = SEVERITY_WORDS[severity];
  const level = { high: 3, medium: 2, low: 1 }[severity];
  return (
    <span
      title={`${label}: ${text}`}
      className="inline-flex items-center gap-1.5 whitespace-nowrap"
    >
      <span
        aria-hidden="true"
        className={cn(
          "flex items-end gap-px",
          severity === "high"
            ? "text-negative"
            : severity === "medium"
              ? "text-warning"
              : "text-muted-foreground",
        )}
      >
        {[1, 2, 3].map((bar) => (
          <span
            key={bar}
            className={cn("w-1 bg-current", bar > level && "opacity-25")}
            style={{ height: `${bar * 4}px` }}
          />
        ))}
      </span>
      {children ?? label}
    </span>
  );
}

/** Open findings by how grave they are, and how many were settled. */
export function FindingCounts({
  open,
  fixed,
  dismissed,
}: {
  open: SeverityCounts;
  fixed: number;
  dismissed: number;
}) {
  const settled = [fixed && `${fixed} fixed`, dismissed && `${dismissed} dismissed`].filter(
    Boolean,
  );
  const severities = (["high", "medium", "low"] as const).filter((severity) => open[severity]);
  if (!severities.length && !settled.length)
    return <span className="text-muted-foreground">None</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
      {severities.map((severity) => (
        <SeverityMark key={severity} severity={severity}>
          {open[severity]}
          <span className="sr-only">{SEVERITY_WORDS[severity].label}</span>
        </SeverityMark>
      ))}
      {settled.length > 0 && (
        <span className="whitespace-nowrap text-muted-foreground">{settled.join(", ")}</span>
      )}
    </span>
  );
}

/** Changed files that a model did not get, and why. */
export const Omitted = ({ files }: { files: ReviewDetail["omitted"] }) => (
  <Panel>
    <ul className="max-h-96 divide-y overflow-y-auto">
      {files.map(({ path, why }) => (
        <li key={path} className="flex flex-wrap justify-between gap-x-6 gap-y-0.5 px-4 py-2">
          <Written>{path}</Written>
          <span className="text-muted-foreground">{OMITTED[why]}</span>
        </li>
      ))}
    </ul>
  </Panel>
);

/** What people thought of a comment. */
export function Reactions({ good, bad }: { good: number; bad: number }) {
  if (!good && !bad) return null;
  return (
    <span className="inline-flex items-center gap-3 whitespace-nowrap text-muted-foreground">
      {good > 0 && (
        <span
          title={count(good, "thumbs up", "thumbs up")}
          className="inline-flex items-center gap-1"
        >
          <ThumbsUpIcon aria-hidden="true" className="size-3.5" />
          {formatNumber(good)}
          <span className="sr-only">thumbs up</span>
        </span>
      )}
      {bad > 0 && (
        <span
          title={count(bad, "thumbs down", "thumbs down")}
          className="inline-flex items-center gap-1"
        >
          <ThumbsDownIcon aria-hidden="true" className="size-3.5" />
          {formatNumber(bad)}
          <span className="sr-only">thumbs down</span>
        </span>
      )}
    </span>
  );
}

/** Every emoji that a comment got, with how often. */
export function Emojis({ reactions }: { reactions: Record<string, number> }) {
  const given = mostGiven(reactions);
  if (!given.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
      {given.map(({ name, count }) => (
        <Emoji key={name} name={name} count={count} />
      ))}
    </span>
  );
}
export const Emoji = ({ name, count }: { name: string; count: number }) => (
  <span title={spokenOf(name)} className="inline-flex items-center gap-1 whitespace-nowrap">
    <span aria-hidden="true">{glyphOf(name)}</span>
    <span className="tabular-nums">{formatNumber(count)}</span>
    <span className="sr-only">{spokenOf(name)}</span>
  </span>
);

export const Reason = ({ reason }: { reason: ReviewReason }) => (
  <Hint text={REASONS[reason].text}>
    <span className="underline decoration-dotted underline-offset-4">{REASONS[reason].label}</span>
  </Hint>
);

/** Nothing on the page moves while no process looks after it. */
export function NotRunning({ service }: { service: Json<ReviewService> }) {
  if (service.idle || !service.lookedAt)
    return (
      <Panel className="grid justify-items-start gap-3 p-4">
        <div className="grid gap-1">
          <h2 className="text-sm font-medium">Auto review watches nothing yet</h2>
          <p className="max-w-3xl text-muted-foreground">
            Choose the groups or repositories to review. Auto review takes them up within seconds if
            its service runs. This command starts it on a machine for trying it out.
          </p>
        </div>
        <Button asChild>
          <Link to={to.reviewSettings}>Choose repositories</Link>
        </Button>
        <CommandLine label="Copy the command">pnpm auto-review</CommandLine>
      </Panel>
    );
  if (service.running) return null;
  return (
    <Panel className="grid justify-items-start gap-3 p-4">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">Auto review is not running</h2>
        <p className="max-w-3xl text-muted-foreground">
          It last looked for new requests <Ago at={service.lookedAt} />, and what is below has stood
          still since then. Start the service, or this command on a machine for trying it out.
        </p>
      </div>
      <CommandLine label="Copy the command">pnpm auto-review</CommandLine>
    </Panel>
  );
}
