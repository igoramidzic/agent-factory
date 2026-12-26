/** Rows that only the timeline of a task from before chats has. */
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  ListChecksIcon,
} from "lucide-react";
import { useState } from "react";
import { GitlabIcon } from "@/components/gitlab-icon";
import { Markdown, MarkdownPreview } from "@/components/markdown";
import { RequesterMessage } from "@/components/message";
import { ActivityLine, Disclosure, Output, Row } from "@/components/work-rows";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CopiedMarkdown } from "@/lib/copy-message";
import { formatDuration, isGitLabRequest } from "@/lib/format";
import type { CheckResult, OlderItem, ReviewRound } from "@/lib/older-events";
import { SETUP_STEPS, STEP_LABEL } from "@/lib/steps";
import { updatePreview, type ThreadEntry } from "@/lib/thread";
import { cn } from "@/lib/utils";

export function OlderRow({
  item,
  at,
}: {
  item: OlderItem | Extract<ThreadEntry, { kind: "verification" }>;
  /** Its time, when that is worth showing. */
  at: string | undefined;
}) {
  switch (item.kind) {
    case "step":
      return (
        <Row
          at={at}
          className={
            SETUP_STEPS.has(item.step)
              ? "py-1 text-muted-foreground"
              : "mt-2 border-t pt-3 first:mt-0 first:border-t-0"
          }
        >
          <p className={cn("text-xs", !SETUP_STEPS.has(item.step) && "font-semibold")}>
            {STEP_LABEL[item.step] ?? item.step}
            {item.detail && (
              <span className="ml-2 font-normal text-muted-foreground">{item.detail}</span>
            )}
          </p>
        </Row>
      );
    case "checks":
      return (
        <Row at={at}>
          <Checks checks={item.checks} />
        </Row>
      );
    case "verification": {
      const failed = item.checks.filter((check) => !check.passed).length;
      const count = item.checks.length;
      const label = count
        ? `${count} ${count === 1 ? "check" : "checks"}${failed ? "" : " passed"}`
        : "Checks";
      return (
        <Row>
          <ActivityLine
            icon={ListChecksIcon}
            label={label}
            warning={failed ? `${failed} failed` : undefined}
          >
            {count > 0 && <Checks checks={item.checks} />}
          </ActivityLine>
        </Row>
      );
    }
    case "review":
      return (
        <Row at={at}>
          <Review review={item.review} />
        </Row>
      );
    case "question":
      return (
        <Row at={at}>
          <p className="flex items-center gap-1.5 text-xs font-medium">
            <CircleHelpIcon className="size-3.5 text-primary" />
            Asked you
          </p>
          <Markdown text={item.question} className="line-clamp-2 text-xs text-muted-foreground" />
        </Row>
      );
    case "answer":
      return <Answer item={item} />;
    case "pr": {
      const gitlab = item.url && isGitLabRequest(item.url);
      const RequestIcon = gitlab ? GitlabIcon : GitPullRequestIcon;
      return (
        <Row at={at}>
          <p className="flex items-center gap-1.5 text-xs font-medium">
            <RequestIcon className="size-3.5 text-positive" />
            Merge request {item.updated ? "updated" : "opened"}
            {item.url && (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="font-normal underline underline-offset-4"
              >
                {item.number !== undefined ? `${gitlab ? "!" : "#"}${item.number}` : "link"}
              </a>
            )}
          </p>
        </Row>
      );
    }
    case "branch":
      return (
        <Row at={at}>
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
                {isGitLabRequest(item.url) && <GitlabIcon className="mr-1 inline size-3.5" />}
                open a merge request
              </a>
            )}
          </p>
        </Row>
      );
  }
}

/** What the requester answered, each choice under the question it settles. */
function Answer({ item }: { item: Extract<OlderItem, { kind: "answer" }> }) {
  const { at, text, responses } = item;
  const copy = (text || responses) && (
    <>
      {responses?.map(({ question, answer, note }, index) => (
        <div key={index}>
          <CopiedMarkdown text={question} />
          <p>
            <strong>{answer}</strong>
          </p>
          {note && <p>{note}</p>}
        </div>
      ))}
      {text && <p>{text}</p>}
    </>
  );
  return (
    <li>
      <RequesterMessage at={at} copy={copy} requester={undefined} answer>
        {responses && (
          <dl className="grid grid-cols-1 divide-y text-sm wrap-anywhere">
            {responses.map(({ question, answer, note }, index) => (
              <div key={index} className="grid gap-1.5 py-3 first:pt-0 last:pb-0">
                <dt className="text-xs/relaxed text-muted-foreground">
                  <Markdown text={question} />
                </dt>
                <dd className="font-medium whitespace-pre-wrap leading-relaxed">{answer}</dd>
                {note && <dd className="whitespace-pre-wrap">{note}</dd>}
              </div>
            ))}
          </dl>
        )}
        {text && <p className="whitespace-pre-wrap">{text}</p>}
        {!responses && !text && <p>Answer submitted</p>}
      </RequesterMessage>
    </li>
  );
}

function Checks({ checks }: { checks: CheckResult[] }) {
  return (
    <ul className="grid grid-cols-1 gap-1">
      {checks.map((check, index) => (
        <li key={index}>
          <Disclosure
            className="text-xs"
            summary={
              <>
                {check.passed ? (
                  <CircleCheckIcon className="h-lh w-3.5 shrink-0 text-positive" />
                ) : (
                  <CircleXIcon className="h-lh w-3.5 shrink-0 text-negative" />
                )}
                <span className="sr-only">{check.passed ? "Passed" : "Failed"}</span>
                <code className="min-w-0 flex-1 font-mono wrap-anywhere whitespace-pre-wrap">
                  {check.command}
                </code>
                {!check.passed && check.failedOnBase && (
                  <span className="max-w-[30%] text-muted-foreground">fails on base too</span>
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

/** An agent's report. A long one shows its first lines, with the rest one click away. */
export function AgentUpdate({
  text,
  submission,
}: {
  text: string;
  submission?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const preview = updatePreview(text);
  if (!preview) return <Markdown text={text} className="text-[0.9375rem]/relaxed" />;

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="grid grid-cols-1 gap-1 text-[0.9375rem]/relaxed"
    >
      {!open && <MarkdownPreview text={preview} multiline />}
      <CollapsibleTrigger className="w-fit items-center gap-1 py-1 text-xs text-muted-foreground hover:text-foreground">
        {open ? "Hide details" : "Show details"}
        <ChevronRightIcon className="size-3.5 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <Markdown text={text} />
        {submission && (
          <div className="mt-3 grid grid-cols-1 gap-1 border-l border-input pl-3">
            <p className="text-xs font-medium text-muted-foreground">Submitted summary</p>
            <Markdown text={submission} />
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Review({ review }: { review: ReviewRound }) {
  const approved = review.verdict === "approve";
  return (
    <div className="grid gap-2 border bg-card p-3 text-xs">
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
      {review.summary && <AgentUpdate text={review.summary} />}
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
