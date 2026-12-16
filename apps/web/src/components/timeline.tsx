import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  UserIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { AgentLabel } from "@/components/agents";
import type { CheckResult, ReviewRound, TimelineItem } from "@/lib/activity";
import { formatClock, formatDuration } from "@/lib/format";
import { STEP_LABEL } from "@/lib/steps";
import { cn } from "@/lib/utils";
import { Markdown } from "@/components/markdown";

type ToolItem = Extract<TimelineItem, { kind: "tool" }>;
type Entry = TimelineItem | { kind: "tools"; seq: number; at: string; tools: ToolItem[] };

/** Runs of tool calls shorter than this stay as they are; longer ones fold into one line. */
const FOLD_AT = 3;

function fold(items: TimelineItem[]): Entry[] {
  const out: Entry[] = [];
  let run: ToolItem[] = [];
  const flush = () => {
    if (run.length >= FOLD_AT)
      out.push({ kind: "tools", seq: run[0]!.seq, at: run[0]!.at, tools: run });
    else out.push(...run);
    run = [];
  };
  for (const item of items) {
    if (item.kind === "tool") run.push(item);
    else {
      flush();
      out.push(item);
    }
  }
  flush();
  return out;
}

function Row({ at, children, className }: { at: string; children: ReactNode; className?: string }) {
  return (
    <li className={cn("group/row flex gap-3 px-4 py-1.5", className)}>
      <time className="w-14 shrink-0 pt-px font-mono text-[0.6875rem] text-muted-foreground/70 tabular-nums">
        {formatClock(at).slice(0, 5)}
      </time>
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-1">{children}</div>
    </li>
  );
}

function Output({ text }: { text: string }) {
  return (
    <pre className="mt-1.5 max-h-72 overflow-auto bg-muted p-2.5 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap">
      {text.trimEnd()}
    </pre>
  );
}

/** A disclosure line: a chevron that turns, a summary, and what opens under it. */
function Disclosure({
  summary,
  children,
  className,
}: {
  summary: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  if (!children)
    return <div className={cn("flex items-start gap-2 pl-5", className)}>{summary}</div>;
  return (
    <Collapsible>
      <CollapsibleTrigger className={cn("w-full items-start gap-2", className)}>
        <ChevronRightIcon className="mt-px size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent className="pl-5">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function ToolLine({ item }: { item: ToolItem }) {
  const result = item.result;
  return (
    <Disclosure
      className="font-mono text-xs"
      summary={
        <>
          {/* A long name or command wraps; the duration keeps its place on the right. */}
          <span className="min-w-0 flex-1 break-all">
            <span className="font-medium">{item.name}</span>
            {item.summary && <span className="text-muted-foreground"> {item.summary}</span>}
          </span>
          <span
            className={cn(
              "shrink-0 tabular-nums",
              result?.failed ? "font-medium text-negative" : "text-muted-foreground/70",
            )}
          >
            {result
              ? result.failed
                ? result.status
                : result.durationMs !== undefined
                  ? formatDuration(result.durationMs)
                  : ""
              : "…"}
          </span>
        </>
      }
    >
      {result?.output && <Output text={result.output} />}
    </Disclosure>
  );
}

function ToolRun({ tools, live }: { tools: ToolItem[]; live: boolean }) {
  const failed = tools.filter((tool) => tool.result?.failed).length;
  const last = tools.at(-1)!;
  const running = live && !last.result;
  return (
    <>
      <Disclosure
        className="text-xs text-muted-foreground"
        summary={
          <>
            <span>
              Ran {tools.length} tools
              {failed > 0 && <span className="text-negative"> · {failed} failed</span>}
            </span>
          </>
        }
      >
        <div className="grid gap-1 pt-1">
          {tools.map((tool) => (
            <ToolLine key={tool.seq} item={tool} />
          ))}
        </div>
      </Disclosure>
      {running && <ToolLine item={last} />}
    </>
  );
}

function Checks({ checks }: { checks: CheckResult[] }) {
  return (
    <ul className="grid gap-1">
      {checks.map((check, index) => (
        <li key={index}>
          <Disclosure
            className="text-xs"
            summary={
              <>
                {check.passed ? (
                  <CircleCheckIcon className="size-3.5 shrink-0 text-positive" />
                ) : (
                  <CircleXIcon className="size-3.5 shrink-0 text-negative" />
                )}
                <span className="sr-only">{check.passed ? "Passed" : "Failed"}</span>
                <code className="min-w-0 truncate font-mono">{check.command}</code>
                {!check.passed && check.failedOnBase && (
                  <span className="shrink-0 text-muted-foreground">fails on base too</span>
                )}
                {check.durationMs !== undefined && (
                  <span className="ml-auto shrink-0 text-muted-foreground/70 tabular-nums">
                    {formatDuration(check.durationMs)}
                  </span>
                )}
              </>
            }
          >
            {check.output && <Output text={check.output} />}
          </Disclosure>
        </li>
      ))}
    </ul>
  );
}

function Review({ review }: { review: ReviewRound }) {
  const approved = review.verdict === "approve";
  return (
    <div className="grid gap-2 border bg-muted/30 p-3 text-xs">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        Review {review.round !== undefined && `round ${review.round}`}
        {review.verdict && (
          <span
            className={cn(
              "inline-flex h-5 items-center gap-1 px-1.5 capitalize",
              approved ? "bg-positive/10 text-positive" : "bg-warning/10 text-warning",
            )}
          >
            {approved ? (
              <CircleCheckIcon className="size-3" />
            ) : (
              <CircleHelpIcon className="size-3" />
            )}
            {review.verdict.replaceAll("_", " ")}
          </span>
        )}
        {review.advisory && <span className="font-normal text-muted-foreground">advisory</span>}
      </p>
      {review.summary && (
        <Markdown text={review.summary} className="line-clamp-4 text-muted-foreground" />
      )}
      {review.findings.length > 0 && (
        <ul className="grid gap-1">
          {review.findings.map((finding, index) => {
            const serious = finding.severity === "blocker" || finding.severity === "major";
            return (
              <li key={finding.id ?? index} className="flex items-baseline gap-2">
                <span
                  className={cn(
                    "shrink-0 px-1 text-[0.6875rem] font-medium uppercase",
                    serious ? "bg-negative/10 text-negative" : "bg-muted text-muted-foreground",
                  )}
                >
                  {finding.severity}
                </span>
                <span className="min-w-0" title={finding.where}>
                  {finding.title}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Item({
  item,
  live,
  requester,
}: {
  item: Entry;
  live: boolean;
  requester: string | undefined;
}) {
  switch (item.kind) {
    case "step":
      return (
        <Row at={item.at} className="mt-2 border-t pt-3 first:mt-0 first:border-t-0">
          <p className="text-xs font-semibold">
            {STEP_LABEL[item.step] ?? item.step}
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
          <Markdown text={item.text} className="text-xs/relaxed" />
        </Row>
      );
    case "tool":
      return (
        <Row at={item.at}>
          <ToolLine item={item} />
        </Row>
      );
    case "tools":
      return (
        <Row at={item.at}>
          <ToolRun tools={item.tools} live={live} />
        </Row>
      );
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
          <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <UserIcon className="size-3.5" /> {requester ?? "You"}
          </p>
          <Markdown
            text={item.text}
            className="justify-self-start bg-primary/5 px-3 py-2 text-xs/relaxed dark:bg-primary/10"
          />
        </Row>
      );
    case "question":
      return (
        <Row at={item.at}>
          <p className="flex items-center gap-1.5 text-xs font-medium">
            <CircleHelpIcon className="size-3.5 text-warning" />
            Asked {requester ?? "you"}
          </p>
          <Markdown text={item.question} className="line-clamp-2 text-xs text-muted-foreground" />
        </Row>
      );
    case "answer":
      return (
        <Row at={item.at}>
          <p className="text-xs text-muted-foreground">
            {requester ?? "You"} answered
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
          <p className="flex items-center gap-1.5 text-xs" title={item.reason}>
            <GitBranchIcon className="size-3.5 text-muted-foreground" />
            <span className="font-medium">{item.target}</span>
          </p>
        </Row>
      );
    case "pr":
      return (
        <Row at={item.at}>
          <p className="flex items-center gap-1.5 text-xs font-medium">
            <GitPullRequestIcon className="size-3.5 text-positive" />
            Merge request {item.updated ? "updated" : "opened"}
            {item.url && (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="font-normal underline underline-offset-4"
              >
                {item.number !== undefined ? `#${item.number}` : "link"}
              </a>
            )}
          </p>
        </Row>
      );
    case "branch":
      return (
        <Row at={item.at}>
          <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
            <GitBranchIcon className="size-3.5 text-positive" />
            Branch {item.updated ? "updated" : "pushed"}
            <span className="font-mono font-normal">{item.branch}</span>
            {item.url && (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="font-normal underline underline-offset-4"
              >
                open a merge request
              </a>
            )}
          </p>
        </Row>
      );
    case "log":
      return (
        <Row at={item.at}>
          <Markdown text={item.text} className="line-clamp-3 text-xs text-muted-foreground" />
        </Row>
      );
    case "outcome": {
      const completed = item.outcome === "completed";
      return (
        <Row at={item.at} className="mt-2 border-t pt-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold capitalize">
            {completed ? (
              <CircleCheckIcon className="size-4 text-positive" />
            ) : (
              <CircleXIcon
                className={cn(
                  "size-4",
                  item.outcome === "failed" ? "text-negative" : "text-muted-foreground",
                )}
              />
            )}
            {item.outcome}
          </p>
          {item.text && <Markdown text={item.text} className="text-xs/relaxed" />}
        </Row>
      );
    }
  }
}

export function Timeline({
  items,
  live = false,
  requester,
}: {
  items: TimelineItem[];
  live?: boolean;
  /** Whose task it is, when not the reader's: their messages and answers are not "yours". */
  requester?: string | undefined;
}) {
  return (
    <ol className="py-2">
      {fold(items).map((item) => (
        <Item key={item.seq} item={item} live={live} requester={requester} />
      ))}
    </ol>
  );
}
