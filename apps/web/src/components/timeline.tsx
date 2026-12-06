import {
  CircleCheckIcon,
  CircleXIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  MessageCircleQuestionIcon,
  UserIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { AgentLabel } from "@/components/agents";
import type { CheckResult, ReviewRound, TimelineItem } from "@/lib/activity";
import { formatClock, formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

const STEP_TITLE: Record<string, string> = {
  resolve: "Finding the repository",
  workspace: "Preparing the sandbox",
  implement: "Implementing",
  verify: "Running the checks",
  review: "Reviewing",
  publish: "Publishing",
};

function Row({ at, children, className }: { at: string; children: ReactNode; className?: string }) {
  return (
    <li className={cn("flex gap-3 px-4 py-1.5", className)}>
      <time className="w-16 shrink-0 pt-0.5 text-[11px] text-muted-foreground tabular-nums">
        {formatClock(at)}
      </time>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

function Checks({ checks }: { checks: CheckResult[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {checks.map((check, index) => (
        <li key={index} className="text-sm">
          <details className="group" open={false}>
            <summary
              className={cn(
                "flex items-center gap-2",
                check.output ? "cursor-pointer" : "list-none",
              )}
            >
              {check.passed ? (
                <CircleCheckIcon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <CircleXIcon className="size-4 shrink-0 text-red-600 dark:text-red-400" />
              )}
              <span className="sr-only">{check.passed ? "Passed" : "Failed"}</span>
              <code className="truncate font-mono text-xs">{check.command}</code>
              {!check.passed && check.failedOnBase && (
                <span className="text-xs text-muted-foreground">also fails on the base commit</span>
              )}
              {check.durationMs !== undefined && (
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {formatDuration(check.durationMs)}
                </span>
              )}
            </summary>
            {check.output && <Output text={check.output} />}
          </details>
        </li>
      ))}
    </ul>
  );
}

function Output({ text }: { text: string }) {
  return (
    <pre className="mt-1.5 max-h-72 overflow-auto rounded-md bg-muted p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
      {text.trimEnd()}
    </pre>
  );
}

function Review({ review }: { review: ReviewRound }) {
  const approved = review.verdict === "approve";
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
        Review round {review.round ?? "?"}
        {review.verdict && (
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
              approved
                ? "text-emerald-700 dark:text-emerald-400"
                : "text-amber-700 dark:text-amber-400",
            )}
          >
            {approved ? (
              <CircleCheckIcon className="size-3" />
            ) : (
              <MessageCircleQuestionIcon className="size-3" />
            )}
            {review.verdict.replaceAll("_", " ")}
          </span>
        )}
        {review.advisory && (
          <span className="text-xs font-normal text-muted-foreground">advisory</span>
        )}
      </p>
      {review.summary && (
        <p className="mt-1.5 text-sm whitespace-pre-wrap text-muted-foreground">{review.summary}</p>
      )}
      {review.findings.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {review.findings.map((finding, index) => (
            <li key={finding.id ?? index} className="flex items-baseline gap-2 text-sm">
              <span
                className={cn(
                  "shrink-0 rounded border px-1.5 text-[11px] font-medium uppercase",
                  (finding.severity === "blocker" || finding.severity === "major") &&
                    "border-red-500/50 text-red-700 dark:text-red-400",
                )}
              >
                {finding.severity}
              </span>
              <span className="min-w-0">
                {finding.id && (
                  <span className="mr-1.5 font-mono text-xs text-muted-foreground">
                    {finding.id}
                  </span>
                )}
                {finding.title}
                {finding.where && (
                  <span className="ml-1.5 font-mono text-xs text-muted-foreground">
                    {finding.where}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Item({ item }: { item: TimelineItem }) {
  switch (item.kind) {
    case "step":
      return (
        <Row at={item.at} className="mt-2 border-t pt-3 first:mt-0 first:border-t-0">
          <p className="text-sm font-semibold">
            {STEP_TITLE[item.step] ?? item.step}
            {item.detail && (
              <span className="ml-2 font-normal text-muted-foreground">{item.detail}</span>
            )}
          </p>
        </Row>
      );
    case "message":
      return (
        <Row at={item.at}>
          <AgentLabel role={item.role} className="text-muted-foreground" />
          <p className="text-sm whitespace-pre-wrap">{item.text}</p>
        </Row>
      );
    case "tool": {
      const result = item.result;
      return (
        <Row at={item.at}>
          <details>
            <summary
              className={cn(
                "flex items-center gap-2 font-mono text-xs",
                result?.output ? "cursor-pointer" : "list-none",
              )}
            >
              <span className="shrink-0 font-medium">{item.name}</span>
              <span className="truncate text-muted-foreground">{item.summary}</span>
              <span
                className={cn(
                  "ml-auto shrink-0 tabular-nums",
                  result?.failed
                    ? "font-medium text-red-600 dark:text-red-400"
                    : "text-muted-foreground",
                )}
              >
                {result
                  ? `${result.status}${result.durationMs !== undefined ? ` · ${formatDuration(result.durationMs)}` : ""}`
                  : "running"}
              </span>
            </summary>
            {result?.output && <Output text={result.output} />}
          </details>
        </Row>
      );
    }
    case "checks":
      return (
        <Row at={item.at}>
          <Checks checks={item.checks} />
        </Row>
      );
    case "review":
      return (
        <Row at={item.at}>
          <Review review={item.review} />
        </Row>
      );
    case "user":
      return (
        <Row at={item.at}>
          <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <UserIcon className="size-3.5" /> You{item.steer && " (while it was working)"}
          </p>
          <p className="rounded-lg bg-primary/5 px-3 py-2 text-sm whitespace-pre-wrap">
            {item.text}
          </p>
        </Row>
      );
    case "question":
      return (
        <Row at={item.at}>
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <MessageCircleQuestionIcon className="size-4 text-amber-600 dark:text-amber-400" />
            Asked for your input
          </p>
          <p className="mt-0.5 line-clamp-3 text-sm whitespace-pre-wrap text-muted-foreground">
            {item.question}
          </p>
        </Row>
      );
    case "answer":
      return (
        <Row at={item.at}>
          <p className="text-sm text-muted-foreground">
            Answered
            {item.text && (
              <>
                : <span className="text-foreground">{item.text}</span>
              </>
            )}
          </p>
        </Row>
      );
    case "repo":
      return (
        <Row at={item.at}>
          <p className="flex items-center gap-1.5 text-sm">
            <GitBranchIcon className="size-4 text-muted-foreground" />
            Repository: <span className="font-medium">{item.target}</span>
          </p>
          {item.reason && <p className="text-xs text-muted-foreground">{item.reason}</p>}
        </Row>
      );
    case "pr":
      return (
        <Row at={item.at}>
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <GitPullRequestIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
            Pull request {item.updated ? "updated" : "opened"}
            {item.url && (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="font-normal underline underline-offset-2"
              >
                {item.number !== undefined ? `#${item.number}` : item.url}
              </a>
            )}
          </p>
        </Row>
      );
    case "log":
      return (
        <Row at={item.at}>
          <p className="text-xs whitespace-pre-wrap text-muted-foreground">{item.text}</p>
        </Row>
      );
    case "outcome": {
      const failed = item.outcome === "failed";
      return (
        <Row at={item.at} className="mt-2 border-t pt-3">
          <p className="flex items-center gap-1.5 text-sm font-semibold capitalize">
            {item.outcome === "completed" ? (
              <CircleCheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <CircleXIcon
                className={cn(
                  "size-4",
                  failed ? "text-red-600 dark:text-red-400" : "text-muted-foreground",
                )}
              />
            )}
            {item.outcome}
          </p>
          {item.text && <p className="mt-1 text-sm whitespace-pre-wrap">{item.text}</p>}
        </Row>
      );
    }
  }
}

export function Timeline({ items }: { items: TimelineItem[] }) {
  return (
    <ol className="py-2">
      {items.map((item) => (
        <Item key={item.seq} item={item} />
      ))}
    </ol>
  );
}
