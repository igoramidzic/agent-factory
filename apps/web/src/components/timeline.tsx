import { AgentNotice, StartedAgents } from "./agents";
import { Checklist, Elapsed } from "./checklist";
import { DocumentCards } from "./documents";
import { MemoryDetails } from "./memory-details";
import { PluginActionOutcome, PluginActions } from "./plugin-actions";
import { SentMarkdown, SkillName } from "./sent-text";
import { SkillDraftCard, SkillDraftOutcome } from "./skill-draft";
import { SentFiles } from "./chat-files";
import { JiraLogo } from "./jira-logo";
import { PublicationStep, publishing } from "./publication-step";
import { AnswerSources, CitedAnswer } from "./source-preview";
import {
  MessageCircleIcon,
  NetworkIcon,
  GlobeIcon,
  BanIcon,
  BoxIcon,
  BrainIcon,
  SquareTerminalIcon,
  ListChecksIcon,
  ScrollTextIcon,
  type LucideIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  CopyIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  SendIcon,
} from "lucide-react";
import {
  Fragment,
  memo,
  useContext,
  useEffect,
  useState,
  useRef,
  useLayoutEffect,
  type ReactNode,
} from "react";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import {
  threadEntries,
  toolLabel,
  workLabel,
  updatePreview,
  type ToolItem,
  type CommandItem,
  type ThreadEntry as Entry,
  type CheckResult,
  type ReviewRound,
  type TimelineItem,
  type MessageFiles,
} from "@/lib/activity";
import { GitlabIcon } from "@/components/gitlab-icon";
import { Button } from "@/components/ui/button";
import { CopiedMarkdown, copyFormatted } from "@/lib/copy-message";
import { isGitLabRequest, formatClock, formatDuration, formatElapsed } from "@/lib/format";
import { SETUP_STEPS, STEP_LABEL } from "@/lib/steps";
import { useRepoLabel } from "@/lib/repo-label";
import { cn, reducedMotion } from "@/lib/utils";
import { boxExplanation } from "@af/core/api-contract";
import {
  CommandProgress,
  commandLabel,
  CheckTiming,
  DraftWarning,
  SetupIssue,
  setupStatus,
  uncertainStatus,
  UncertainIssue,
} from "./command-progress";
import { Markdown, MarkdownPreview } from "@/components/markdown";
import { ModelChange } from "@/components/model-change";
import { Reveal, RevealGrew } from "@/components/reveal";

/** Shown while its message is hovered or holds the focus, and always where nothing can hover. */
const ON_HOVER =
  "opacity-0 transition-opacity group-hover/message:opacity-100 group-has-focus-visible/message:opacity-100 [@media(hover:none)]:opacity-100";

function CopyMessage({ copy, className }: { copy: ReactNode; className?: string }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title="Copy message"
      aria-label="Copy message"
      className={cn("text-muted-foreground [&_svg]:size-3.5", className)}
      onClick={() => void copyFormatted(copy, "Message")}
    >
      <CopyIcon />
    </Button>
  );
}

function MessageTime({ at, className }: { at: string; className?: string }) {
  return (
    <time
      dateTime={at}
      className={cn("font-mono text-[0.6875rem] text-muted-foreground", className)}
    >
      {formatClock(at).slice(0, 5)}
    </time>
  );
}

/** Under what the agent said. Needs a `group/message` around the message. */
function ReplyFooter({ at, text }: { at: string; text: string }) {
  return (
    <div className="flex h-6 items-center gap-1">
      <CopyMessage copy={<CopiedMarkdown text={text} />} className="-ml-1.5" />
      <MessageTime at={at} className={ON_HOVER} />
    </div>
  );
}

/** In a sub-agent's chat: who wrote what the agent of the chat that started it sent. */
export const FROM_MAIN_CHAT = "From the main chat";

export function RequesterMessage({
  at,
  copy,
  requester,
  files,
  children,
  answer = false,
}: {
  at: string;
  /** What copying the message gives. */
  copy: ReactNode;
  /** Who wrote it, when not the reader. */
  requester: string | undefined;
  files?: MessageFiles;
  children: ReactNode;
  answer?: boolean;
}) {
  return (
    <div className="group/message relative ml-auto grid w-fit max-w-[90%] grid-cols-1 gap-1.5 pt-3 sm:max-w-[80%]">
      {/* The reader's own messages are plain from their side of the chat. */}
      <div
        className={requester ? "text-right text-xs font-medium text-muted-foreground" : "sr-only"}
      >
        {requester ?? "You"}
        {answer && " answered"}
      </div>
      {files && <SentFiles {...files} />}
      <div className="max-w-full justify-self-end border bg-card px-4 py-3 text-[0.9375rem]/relaxed shadow-xs">
        {children}
      </div>
      {/* Faded as one, so the time and the button arrive together. */}
      <div className={cn("flex h-6 items-center justify-end gap-1", ON_HOVER)}>
        <MessageTime at={at} />
        {copy && <CopyMessage copy={copy} className="-mr-1.5" />}
      </div>
    </div>
  );
}

/** An answer to copy, each choice under the question it settles. */
function CopiedAnswer({ text, responses = [] }: Extract<Entry, { kind: "answer" }>) {
  return (
    <>
      {responses.map(({ question, answer, note }, index) => (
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
}

function Row({
  at,
  children,
  className,
}: {
  at: string | undefined;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <li className={cn("grid min-w-0 grid-cols-1 gap-1 py-1.5", className)}>
      {at && (
        <time className="font-mono text-[0.6875rem] text-muted-foreground" dateTime={at}>
          {formatClock(at).slice(0, 5)}
        </time>
      )}
      {children}
    </li>
  );
}

function setupIssue(text: string) {
  if (/^Environment: .*could not be used/.test(text)) return "Sandbox image unavailable";
  return /^Setup command failed(?: \(exit -?\d+\))?/.exec(text)?.[0];
}

function Output({ text }: { text: string }) {
  return (
    <pre className="mt-1.5 max-h-72 overflow-auto bg-card p-2.5 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap">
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
        <ChevronRightIcon className="h-lh w-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent className="pl-5">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function Terminal({ text }: { text: string }) {
  const pane = useRef<HTMLPreElement>(null);
  const end = useRef(true);
  useLayoutEffect(() => {
    if (pane.current && end.current) pane.current.scrollTop = pane.current.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={pane}
      tabIndex={0}
      aria-label="Command output"
      onScroll={(e) => {
        const el = e.currentTarget;
        end.current = el.scrollHeight - el.clientHeight - el.scrollTop < 20;
      }}
      className="max-h-64 min-w-0 overflow-auto overscroll-contain bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere"
    >
      {text}
    </pre>
  );
}
/** In folded work, the parent shows draft warnings and an unfinished command is no longer live. */
function Command({ item, folded = false }: { item: CommandItem; folded?: boolean }) {
  const { operation, sha, headSha, result } = item;
  const failure = result?.failure;
  const status = failure
    ? {
        checkout: "Checkout failed",
        restore: "Could not restore draft",
        edit: "Edit failed",
        setup: setupStatus(result?.setupFailure),
        infrastructure:
          result?.boxFailure === "unreachable" ? "Code host did not respond" : "Box failed",
        timeout: "Timed out",
        start: "Could not start",
        access: "Access unavailable",
        uncertain: uncertainStatus(result),
        cancelled: "Cancelled",
        expired: "Wait expired",
      }[failure]
    : result
      ? item.edits
        ? "Edited"
        : "Exit " + result.exitCode
      : folded
        ? "Did not finish"
        : commandLabel(item);
  const Icon = !result
    ? SquareTerminalIcon
    : failure || result.exitCode !== 0
      ? CircleXIcon
      : CircleCheckIcon;
  const tail =
    result && (!item.output || result.truncated)
      ? [result.stdout, result.stderr].filter(Boolean).join("\n")
      : "";
  return (
    <Row at={undefined}>
      <Disclosure
        className="min-w-0 text-xs text-muted-foreground hover:text-foreground"
        summary={
          <>
            <Icon
              className={cn(
                "h-lh w-4 shrink-0",
                result && (failure || result.exitCode !== 0 ? "text-negative" : "text-positive"),
              )}
            />
            <span
              role={folded ? undefined : "status"}
              className={cn("shrink-0", !result && !folded && "shimmer")}
            >
              {status}
            </span>
            {/* While it runs, the status is enough. The command itself is one click away. */}
            {(result || folded) && (
              <span className="min-w-0 truncate font-mono">
                {item.edits
                  ? item.edits.map((e) => e.path).join(", ")
                  : (item.baseline ? "Base · " : "") + operation.command}
              </span>
            )}
            {!!result?.durationMs && !failure && (
              <span className="shrink-0 tabular-nums">{formatDuration(result.durationMs)}</span>
            )}
          </>
        }
      >
        <div className="mt-2 grid min-w-0 grid-cols-1 gap-2 text-xs">
          <code className="whitespace-pre-wrap wrap-anywhere">
            {item.edits
              ? item.edits.map((e) => e.action + " " + e.path).join("\n")
              : operation.cwd + " $ " + operation.command}
          </code>
          <span className="text-muted-foreground">
            {item.revision && "Draft " + item.revision.slice(0, 8) + " · "}
            {sha.slice(0, 10)}
            {result?.warm ? " · Reused setup" : ""}
            {headSha && headSha !== sha ? " · Branch moved to " + headSha.slice(0, 10) : ""}
          </span>
          {!result && !folded && (
            <div className="flex flex-wrap gap-x-2">
              <CommandProgress item={item} />
            </div>
          )}
          {!item.edits && <CheckTiming result={result} timing={result?.timing ?? item} />}
          {failure === "infrastructure" && <p>{boxExplanation(result?.boxFailure)}</p>}
          {failure === "setup" && <SetupIssue failure={result?.setupFailure} />}
          {result?.failure === "uncertain" && <UncertainIssue result={result} />}
          {result?.truncated && <p>Output shortened. Only partial output is available.</p>}
          {(tail || item.output) && <Terminal text={tail || item.output} />}
        </div>
      </Disclosure>
      {!folded && <DraftWarning changes={result?.changes} />}
    </Row>
  );
}

/** Unsaved edits need attention, so they stay visible when the commands are folded. */
function FoldedDraftWarning({ commands }: { commands: CommandItem[] }) {
  const changes = commands.flatMap(({ result }) => result?.changes ?? []);
  return (
    <DraftWarning
      changes={{
        saved: 0,
        unsaved: [...new Set(changes.flatMap(({ unsaved }) => unsaved))],
        ...(changes.some(({ incomplete }) => incomplete) && { incomplete: true }),
      }}
    />
  );
}
function ToolLine({ item, live = false }: { item: ToolItem; live?: boolean }) {
  const result = item.result;
  if (item.name === "web_fetch") {
    const running = live && !result;
    const host = /^Fetch ([^\s/?#@]+)$/.exec(item.summary)?.[1];
    return (
      <ActivityLine
        icon={GlobeIcon}
        label={[toolLabel([item], running), host].filter(Boolean).join(" · ")}
        live={running}
      />
    );
  }
  if (item.name === "jira_read" || item.name === "jira_propose") {
    const running = live && !result;
    return <ActivityLine icon={JiraLogo} label={toolLabel([item], running)} live={running} />;
  }
  // Analyst requests have no public arguments or output to expand.
  if (item.name === "ask_codebase_analyst") {
    const running = live && !result;
    return <ActivityLine icon={NetworkIcon} label={toolLabel([item], running)} live={running} />;
  }
  // What one agent wrote to another is read in the chat it was sent to.
  if (item.name === "message_agent" || item.name === "message_parent") {
    const running = live && !result;
    return <ActivityLine icon={SendIcon} label={toolLabel([item], running)} live={running} />;
  }
  // The check that a chat about a request begins with, and the replies it drafts there.
  if (item.name === "open_request" || item.name === "propose_reply") {
    const running = live && !result;
    const icon = item.name === "open_request" ? GitPullRequestIcon : MessageCircleIcon;
    return <ActivityLine icon={icon} label={toolLabel([item], running)} live={running} />;
  }
  // The text of a skill is on its card.
  if (item.name === "propose_skill" || item.name === "read_skill") {
    const running = live && !result;
    return (
      <ActivityLine
        icon={ScrollTextIcon}
        label={[toolLabel([item], running), item.summary].filter(Boolean).join(" · ")}
        live={running}
      />
    );
  }
  return (
    <Disclosure
      className="font-mono text-xs"
      summary={
        <>
          {/* A long name or command wraps. Failures and timings are routine for agents, so
              neither is shown; only a call still running is marked. */}
          <span className="min-w-0 flex-1 break-all">
            <span className="font-medium">{item.name}</span>
            {item.summary && <span className="text-muted-foreground"> {item.summary}</span>}
          </span>
          {!result && <span className="shrink-0 text-muted-foreground/70">…</span>}
        </>
      }
    >
      {result?.output && <Output text={result.output} />}
    </Disclosure>
  );
}

export function ActivityLine({
  icon: Icon,
  label,
  live,
  warning,
  children,
}: {
  icon: LucideIcon;
  label: string;
  live: boolean;
  warning?: string | undefined;
  children?: ReactNode;
}) {
  const summary = (
    <>
      <Icon className="size-4 shrink-0" />
      <span
        role={live ? "status" : undefined}
        className={cn("min-w-0 truncate", live && "shimmer")}
      >
        {label}
      </span>
      {warning && <span className="shrink-0 text-negative">{warning}</span>}
    </>
  );
  const style = "flex min-w-0 items-center gap-2 py-1 text-xs text-muted-foreground";
  if (!children) return <div className={style}>{summary}</div>;
  return (
    <Collapsible>
      <CollapsibleTrigger className={cn(style, "max-w-full hover:text-foreground")}>
        {summary}
        <ChevronRightIcon className="size-3.5 shrink-0 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="my-1 ml-2 grid grid-cols-1 gap-2 border-l border-input py-1 pl-3">
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Tools that read as one plain line each, with nothing of their own to open. */
const PLAIN_TOOLS = [
  "web_fetch",
  "ask_codebase_analyst",
  "jira_read",
  "jira_propose",
  "propose_reply",
  "open_request",
  "propose_skill",
  "read_skill",
  "message_agent",
  "message_parent",
];

function ToolRun({
  tools,
  live,
  completed = false,
}: {
  tools: ToolItem[];
  live: boolean;
  completed?: boolean;
}) {
  if (tools.length === 1 && PLAIN_TOOLS.includes(tools[0]!.name))
    return <ToolLine item={tools[0]!} live={live} />;
  const running = live ? tools.filter((tool) => !tool.result) : [];
  return (
    <ActivityLine
      icon={SquareTerminalIcon}
      label={
        completed
          ? "Used " + tools.length + " tool" + (tools.length === 1 ? "" : "s")
          : toolLabel(running.length ? running : tools, !!running.length)
      }
      live={!!running.length}
    >
      {tools.map((tool) => (
        <ToolLine key={tool.seq} item={tool} live={live} />
      ))}
    </ActivityLine>
  );
}

/**
 * A run of reads, edits and commands as one line, with its rows one click away. A command
 * that is still running or failed stays in view below it.
 */
function WorkRun({
  rows,
  live,
  folded,
}: {
  rows: (ToolItem | CommandItem)[];
  live: boolean;
  folded: boolean;
}) {
  const last = rows.at(-1);
  const shown =
    last?.kind === "execution" &&
    (!last.result || last.result.failure || last.result.exitCode !== 0)
      ? last
      : undefined;
  const rest = shown ? rows.slice(0, -1) : rows;
  const tools = rest.filter((row) => row.kind === "tool");
  const commands = rest.filter((row) => row.kind === "execution");
  const running = live ? tools.findLast((tool) => !tool.result) : undefined;
  const failed = commands.filter(
    ({ result }) => result && (result.failure || result.exitCode !== 0),
  ).length;
  return (
    <>
      {rest.length > 0 && (
        <Row at={undefined}>
          <ActivityLine
            icon={SquareTerminalIcon}
            label={running ? toolLabel([running], true) : workLabel(tools, commands)}
            live={!!running}
            warning={failed ? failed + " failed" : undefined}
          >
            <ol>
              {rest.map((row) =>
                row.kind === "execution" ? (
                  <Command key={row.seq} item={row} folded />
                ) : (
                  <li key={row.seq} className="py-1.5">
                    <ToolLine item={row} live={live} />
                  </li>
                ),
              )}
            </ol>
          </ActivityLine>
          <FoldedDraftWarning commands={commands} />
        </Row>
      )}
      {shown && <Command item={shown} folded={folded} />}
    </>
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

function AgentUpdate({ text, submission }: { text: string; submission?: string | undefined }) {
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

/** How long finished work takes to fold. Keep in step with `--animate-fold`. */
export const FOLD_MS = 450;

/**
 * A chat is read from its end, so folding work would pull everything above it down. This keeps
 * the room the work took, as far as the view reaches, so the work moves up instead. The reply
 * fills the room, and what is left of it closes once the turn is over.
 */
function useFoldRoom(folding: boolean, live: boolean) {
  const list = useRef<HTMLOListElement>(null);
  const height = useRef(0);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      height.current = list.current?.offsetHeight ?? 0;
    });
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = list.current;
    const fold = element?.querySelector("[data-folding]");
    const view = element?.closest("[data-slot=task-history]");
    if (!element || !fold || !view) return;
    element.style.transition = "none";
    // The observer may not have run yet: the rows are still at their full height here.
    const taken = Math.max(height.current, element.offsetHeight);
    element.style.minHeight = taken + "px";
    const box = element.getBoundingClientRect();
    const above = fold.getBoundingClientRect().top - box.top;
    const below =
      view.scrollHeight - view.scrollTop - (box.bottom - view.getBoundingClientRect().top);
    const room = above + view.clientHeight - below;
    element.style.minHeight = Math.min(taken, room) + "px";
  }, [folding]);
  useLayoutEffect(() => {
    if (folding || live || !list.current?.style.minHeight) return;
    // By then a reply shorter than the room has been revealed. A longer one has filled it.
    list.current.style.transition = "min-height 500ms ease-in-out 800ms";
    list.current.style.minHeight = "0px";
  }, [folding, live]);
  return list;
}

/** Work folds under its own key: its last row stays the same as the turn completes. */
function entryKey(item: Entry, previous: Entry | undefined) {
  if (item.kind === "chatWork") return "chatWork-" + (item.rows.at(-1)?.seq ?? item.seq);
  return (isReply(item, previous) ? "reply" : item.kind) + "-" + item.seq;
}

/** The answer to a turn that did some work first. */
const isReply = (item: Entry, previous: Entry | undefined) =>
  item.kind === "message" && previous?.kind === "chatWork" && previous.rows.length > 0;

/** What an entry follows, past what a reply started or wrote between its work and itself. */
function followed(entries: Entry[], index: number) {
  let at = index - 1;
  while (["agents", "documents", "memory"].includes(entries[at]?.kind ?? "")) at -= 1;
  return entries[at];
}

/** What a fold holds, as it was listed before. */
const foldedRows = (item: Entry): Entry[] =>
  item.kind === "chatWork"
    ? [...item.rows, ...(item.checklist ? [item.checklist] : [])]
    : item.kind === "work"
      ? item.items
      : [];

function Rows({
  items,
  folded,
  requester,
}: {
  items: Entry[];
  folded?: boolean;
  requester: string | undefined;
}) {
  return (
    <ol>
      {items.map((entry, index) => (
        <Item
          key={entry.kind + "-" + entry.seq}
          item={entry}
          previous={items[index - 1]}
          live={false}
          folded={folded}
          requester={requester}
        />
      ))}
    </ol>
  );
}

function Item({
  onSideChat,
  item,
  previous,
  live,
  fresh = false,
  folded = false,
  folding = false,
  settled = false,
  unfinished = false,
  requester,
}: {
  onSideChat?: ((id: string) => void) | undefined;
  item: Entry;
  previous: Entry | undefined;
  live: boolean;
  /** Arrived after the chat opened: its text is revealed from the start. */
  fresh?: boolean;
  /** Inside finished work rather than directly in the conversation. */
  folded?: boolean | undefined;
  /** Finished work that was just on screen: its rows slide up into the line that sums it up. */
  folding?: boolean;
  /** Its turn is over, so a reply that was cut short will not grow any more. */
  settled?: boolean;
  /** What it changed is still being published, so the answer does not look like the end yet. */
  unfinished?: boolean;
  requester: string | undefined;
}) {
  const sameMinute =
    previous &&
    Math.floor(Date.parse(previous.at) / 60_000) === Math.floor(Date.parse(item.at) / 60_000);
  const at = sameMinute ? undefined : item.at;

  switch (item.kind) {
    case "execution":
      return <Command item={item} folded={folded} />;
    case "chatWork":
    case "work":
      if (item.kind === "work" && item.items.every((entry) => entry.kind === "agent")) return null;
      return (
        <li
          data-folding={folding || undefined}
          className={cn("py-2", folding && "animate-fold-space")}
        >
          <Collapsible>
            <div className={cn(folding && "grid animate-unfold *:min-h-0 *:overflow-hidden")}>
              <div>
                <CollapsibleTrigger className="items-center gap-1 py-1 text-sm text-muted-foreground hover:text-foreground">
                  Worked for{" "}
                  {formatElapsed(item.kind === "chatWork" ? item.seconds * 1000 : item.durationMs)}
                  <ChevronRightIcon className="size-4 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
                </CollapsibleTrigger>
              </div>
            </div>
            <CollapsibleContent>
              {item.kind === "chatWork" &&
              item.rows.some((row) => row.kind === "message" && row.note) ? (
                // It said what it was doing: the work reads in the order it happened.
                <div className="pl-4 pb-2">
                  <Rows items={foldedRows(item)} folded requester={requester} />
                  <AnswerSources seq={item.seq} citations={item.citations} />
                </div>
              ) : item.kind === "chatWork" ? (
                <div className="pl-4 pb-2">
                  {item.narration && (
                    <Markdown text={item.narration} className="py-1 text-[0.9375rem]/relaxed" />
                  )}
                  {item.tools.length > 0 && <ToolRun tools={item.tools} live={false} completed />}
                  {item.commands.length > 0 && (
                    <ol>
                      {item.commands.map((command) => (
                        <Command key={command.seq} item={command} folded />
                      ))}
                    </ol>
                  )}
                  {item.checklist && (
                    <div className="py-1.5">
                      <Checklist checklist={item.checklist.checklist} state="over" />
                    </div>
                  )}
                  <AnswerSources seq={item.seq} citations={item.citations} />
                </div>
              ) : (
                <div className="pt-2">
                  <Rows items={item.items} folded requester={requester} />
                </div>
              )}
            </CollapsibleContent>
          </Collapsible>
          {folding && (
            <div aria-hidden="true" inert className="grid animate-fold">
              {/* Held by its end, so the rows leave through the top. */}
              <div className="flex min-h-0 flex-col justify-end overflow-hidden">
                <Rows items={foldedRows(item)} requester={requester} />
              </div>
            </div>
          )}
          <FoldedDraftWarning
            commands={
              item.kind === "chatWork"
                ? item.commands
                : item.items.filter((entry) => entry.kind === "execution")
            }
          />
        </li>
      );
    case "setup": {
      const warning = item.items.some((entry) => entry.kind === "log" && setupIssue(entry.text));
      return (
        <Row at={undefined}>
          <ActivityLine
            icon={BoxIcon}
            label={live ? (STEP_LABEL[item.step] ?? "Preparing workspace") : "Workspace setup"}
            live={live}
            warning={warning ? "Setup issue" : undefined}
          >
            <ol>
              {item.items.map((entry, index) => (
                <Item
                  key={entry.seq}
                  item={entry}
                  previous={item.items[index - 1]}
                  live={false}
                  requester={requester}
                />
              ))}
            </ol>
          </ActivityLine>
        </Row>
      );
    }
    case "agent":
      // A boundary for timing and grouping tools across passes.
      return null;
    case "verification": {
      const failed = item.checks.filter((check) => !check.passed).length;
      const count = item.checks.length;
      const label = count
        ? `${count} ${count === 1 ? "check" : "checks"}${failed ? "" : " passed"}`
        : live
          ? "Running checks"
          : "Checks";
      return (
        <Row at={undefined}>
          <ActivityLine
            icon={ListChecksIcon}
            label={label}
            live={live && !count}
            warning={failed ? `${failed} failed` : undefined}
          >
            {count > 0 && <Checks checks={item.checks} />}
          </ActivityLine>
        </Row>
      );
    }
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
    case "message":
      return (
        <Row at={undefined} className="group/message py-2">
          <Reveal text={item.text} fromStart={fresh}>
            {(text) =>
              item.completion ? (
                <CitedAnswer {...item.completion} text={text} />
              ) : item.conversation ? (
                <Markdown text={text} className="text-[0.9375rem]/relaxed" />
              ) : (
                text && <AgentUpdate text={text} submission={item.submission} />
              )
            }
          </Reveal>
          {item.completion?.pluginActions && <PluginActions {...item.completion.pluginActions} />}
          {item.completion?.skillDraft && <SkillDraftCard {...item.completion.skillDraft} />}
          {item.unanswered && (
            <Markdown text={item.unanswered} className="text-[0.9375rem]/relaxed" />
          )}
          {!unfinished && (item.completion || (settled && item.conversation && !item.note)) && (
            <ReplyFooter
              at={item.completion?.at ?? item.at}
              text={[item.text, item.unanswered].filter(Boolean).join("\n\n")}
            />
          )}
        </Row>
      );
    case "checklist":
      return (
        <Row at={undefined}>
          <Checklist checklist={item.checklist} state="over" />
        </Row>
      );
    case "tool":
      return (
        <Row at={at}>
          <ToolLine item={item} />
        </Row>
      );
    case "tools":
      if (item.rows) return <WorkRun rows={item.rows} live={live} folded={folded} />;
      return (
        <Row at={undefined}>
          <ToolRun tools={item.tools} live={live} />
        </Row>
      );
    case "checks":
      return (
        <Row at={at}>
          <Checks checks={item.checks} />
        </Row>
      );
    case "review":
      return (
        <Row at={at}>
          <Review review={item.review} />
        </Row>
      );
    case "agents":
      return (
        <Row at={undefined} className="py-0.5">
          <StartedAgents agents={item.agents} live={live} />
        </Row>
      );
    case "skill":
      return (
        <Row at={undefined} className="py-0.5">
          <p className="flex min-w-0 items-start gap-2 py-1 text-xs text-muted-foreground">
            <ScrollTextIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">
              Used {item.names.length === 1 ? "skill" : "skills"}:{" "}
              {item.names.map((name, index) => (
                <Fragment key={name}>
                  {index > 0 && ", "}
                  <SkillName name={name} />
                </Fragment>
              ))}
            </span>
          </p>
        </Row>
      );
    case "memory":
      return (
        <Row at={undefined} className="py-0.5">
          <ActivityLine
            icon={BrainIcon}
            label={item.update ? "Memory updated" : "Updating memory"}
            live={!item.update}
          >
            {item.update && <MemoryDetails update={item.update} />}
          </ActivityLine>
        </Row>
      );
    case "documents":
      return (
        <Row at={undefined}>
          <DocumentCards documents={item.documents} live={live} />
        </Row>
      );
    case "agentMessage":
      // That a sub-agent's turn ended is said by the line where it was started.
      if (item.report) return null;
      return (
        <Row at={undefined} className="py-0">
          <AgentNotice item={item} />
        </Row>
      );
    case "confirmed":
      return (
        <li>
          <RequesterMessage at={item.at} copy={<p>{item.text}</p>} requester={requester}>
            <p className="whitespace-pre-wrap">{item.text}</p>
          </RequesterMessage>
          {item.pluginActionId && (
            <PluginActionOutcome taskId={item.taskId} id={item.pluginActionId} />
          )}
          {item.skillDraftId && <SkillDraftOutcome taskId={item.taskId} id={item.skillDraftId} />}
        </li>
      );
    case "user":
    case "answer":
      return (
        <li>
          {item.kind === "user" && item.modelChange && <ModelChange {...item.modelChange} />}
          <RequesterMessage
            at={item.at}
            copy={
              item.kind === "answer"
                ? (item.text || item.responses) && <CopiedAnswer {...item} />
                : item.text && <CopiedMarkdown text={item.text} />
            }
            files={item.kind === "user" ? item.files : undefined}
            requester={
              item.kind === "user" && item.automatic
                ? "MR automation"
                : item.kind === "user" && item.fromParent
                  ? FROM_MAIN_CHAT
                  : requester
            }
            answer={item.kind === "answer"}
          >
            {item.kind === "user" ? (
              <>
                {item.sideChatId && onSideChat && (
                  <button
                    type="button"
                    onClick={() => onSideChat(item.sideChatId!)}
                    className="mb-2 flex w-fit items-center gap-1.5 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <MessageCircleIcon aria-hidden="true" className="size-3.5" />
                    From side chat
                  </button>
                )}
                {item.automatic || item.fromParent ? (
                  <Markdown text={item.text} />
                ) : (
                  <SentMarkdown text={item.text} />
                )}
              </>
            ) : (
              <>
                {item.responses && (
                  <dl className="grid grid-cols-1 divide-y text-sm wrap-anywhere">
                    {item.responses.map(({ question, answer, note }, index) => (
                      <div key={index} className="grid gap-1.5 py-3 first:pt-0 last:pb-0">
                        <dt className="text-xs/relaxed text-muted-foreground">
                          <Markdown text={question} />
                        </dt>
                        <dd className="font-medium whitespace-pre-wrap leading-relaxed">
                          {answer}
                        </dd>
                        {note && <dd className="whitespace-pre-wrap">{note}</dd>}
                      </div>
                    ))}
                  </dl>
                )}
                {item.text && <p className="whitespace-pre-wrap">{item.text}</p>}
                {!item.responses && !item.text && <p>Answer submitted</p>}
              </>
            )}
          </RequesterMessage>
        </li>
      );
    case "question":
      return (
        <Row at={at}>
          <p className="flex items-center gap-1.5 text-xs font-medium">
            <CircleHelpIcon className="size-3.5 text-primary" />
            Asked {requester ?? "you"}
          </p>
          <Markdown text={item.question} className="line-clamp-2 text-xs text-muted-foreground" />
        </Row>
      );
    case "repo":
      return (
        <Row at={at}>
          <p className="flex items-center gap-1.5 text-xs" title={item.reason}>
            <GitBranchIcon className="size-3.5 text-muted-foreground" />
            <RepoName path={item.target} />
          </p>
        </Row>
      );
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
    case "publication":
      return (
        <Row at={undefined}>
          <PublicationStep receipt={item.receipt} />
          {item.pluginActions && <PluginActions {...item.pluginActions} />}
        </Row>
      );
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
    case "log": {
      const issue = setupIssue(item.text);
      if (issue) {
        const reason = /^Error: (.+)$/m.exec(item.text)?.[1];
        return (
          <Row at={at}>
            <Disclosure
              className="text-xs font-medium text-negative"
              summary={
                <span className="wrap-anywhere">
                  {issue}
                  {reason && ` · ${reason}`}
                </span>
              }
            >
              <pre className="mt-1.5 bg-muted p-2.5 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap wrap-anywhere">
                {item.text}
              </pre>
            </Disclosure>
          </Row>
        );
      }
      return (
        <Row at={at}>
          <Markdown text={item.text} className="line-clamp-3 text-xs text-muted-foreground" />
        </Row>
      );
    }
    case "outcome": {
      const completed = item.outcome === "completed";
      if (completed && item.text && previous?.kind === "work") {
        return (
          <Row at={undefined} className="group/message">
            <Reveal text={item.text} fromStart={fresh}>
              {(text) => <Markdown text={text} className="text-[0.9375rem]/relaxed" />}
            </Reveal>
            <ReplyFooter at={item.at} text={item.text} />
          </Row>
        );
      }
      return (
        <Row at={at} className="mt-2 border-t pt-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold capitalize">
            {completed ? (
              <CircleCheckIcon className="size-4 text-positive" />
            ) : item.outcome === "cancelled" ? (
              <BanIcon className="size-4 text-muted-foreground" />
            ) : (
              <CircleXIcon className="size-4 text-negative" />
            )}
            {item.outcome}
          </p>
          {item.text && <Markdown text={item.text} className="text-[0.9375rem]/relaxed" />}
        </Row>
      );
    }
  }
}

export const Timeline = memo(function Timeline({
  onSideChat,
  items,
  live = false,
  logs = false,
  requester,
}: {
  onSideChat?: ((id: string) => void) | undefined;
  items: TimelineItem[];
  live?: boolean;
  logs?: boolean;
  /** Whose task it is, when not the reader's: their messages and answers are not "yours". */
  requester?: string | undefined;
}) {
  const { entries, thinking, liveFrom, checklist, now }: ReturnType<typeof threadEntries> = logs
    ? { entries: items, thinking: false, liveFrom: items.length }
    : threadEntries(items, live);
  const keys = entries.map((item, index) => entryKey(item, followed(entries, index)));
  // What was on screen last. What was there when the chat opened shows at once: only work
  // that finishes while it is open folds, and only what arrives later is revealed.
  const before = useRef<{ newest: number; keys: ReadonlySet<string> }>(undefined);
  const { newest = Infinity, keys: listed } = before.current ?? {};
  const foldingKeys =
    !before.current || reducedMotion()
      ? []
      : keys.filter((key, index) => {
          const rows = foldedRows(entries[index]!).filter((row) => row.kind !== "agent");
          return rows[0] && rows[0].seq <= newest && listed && !listed.has(key);
        });
  const foldId = foldingKeys.join();
  const [doneFolding, setDoneFolding] = useState("");
  const folding = foldId !== "" && foldId !== doneFolding;
  const lastFold = folding ? keys.lastIndexOf(foldingKeys.at(-1)!) : -1;
  useEffect(() => {
    if (!folding) return;
    const timer = setTimeout(() => setDoneFolding(foldId), FOLD_MS);
    return () => clearTimeout(timer);
  }, [folding, foldId]);
  useEffect(() => {
    // Until the work has folded, whatever came with it is still to be shown.
    if (!folding)
      before.current = {
        newest: entries.reduce((last, item) => Math.max(last, item.seq), 0),
        keys: new Set(keys),
      };
  });
  // A follow-up can be live while earlier turns are over.
  const turnStart = live
    ? entries.findLastIndex(
        (item) => item.kind === "outcome" || (item.kind === "user" && !item.steer),
      )
    : entries.length;
  const list = useFoldRoom(folding, live);
  const grew = useContext(RevealGrew);
  useLayoutEffect(() => {
    if (!folding) grew?.();
  }, [folding, grew]);
  return (
    <ol ref={list} aria-label="Activity" className="animate-reveal">
      {entries.map((item, index) => {
        const previous = entries[index - 1];
        const next = entries[index + 1];
        const fresh =
          before.current !== undefined &&
          (isReply(item, followed(entries, index)) || item.seq > newest);
        // The reply, and anything else new, waits for the work above it to fold.
        if (folding && index > lastFold && fresh) return null;
        return (
          <Item
            key={keys[index]}
            onSideChat={onSideChat}
            item={item}
            previous={previous}
            live={
              live &&
              (item.kind === "tools" || item.kind === "agents" || item.kind === "documents"
                ? index >= liveFrom
                : index === entries.length - 1)
            }
            fresh={fresh}
            folding={folding && foldingKeys.includes(keys[index]!)}
            settled={!logs && index < turnStart}
            unfinished={next?.kind === "publication" && publishing(next.receipt)}
            requester={requester}
          />
        );
      })}
      {checklist && (
        <li className="py-1.5">
          <Checklist checklist={checklist.checklist} state={live ? "working" : "paused"} />
        </li>
      )}
      {live && !folding && (thinking || checklist) && (
        <li className="flex min-w-0 items-start gap-2 py-2 text-xs text-muted-foreground">
          {now ? (
            <ol className="-my-1.5 min-w-0">
              <Item item={now} previous={undefined} live requester={requester} />
            </ol>
          ) : (
            <span className="shimmer inline-block" role="status">
              {thinking ? "Thinking" : "Working"}
            </span>
          )}
          {checklist && (
            <Elapsed
              since={checklist.since}
              // Level with the line for a tool, which is taller than the one for a command.
              className={now?.kind === "tools" && now.tools.length > 0 ? "pt-1" : ""}
            />
          )}
        </li>
      )}
    </ol>
  );
});

function RepoName({ path }: { path: string }) {
  const short = useRepoLabel()(path);
  return (
    <span className="font-medium" title={short === path ? undefined : path}>
      {short}
    </span>
  );
}
