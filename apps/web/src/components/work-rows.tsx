/** What an agent did, as rows of the timeline: its tool calls, edits and commands. */
import { boxExplanation } from "@af/core/api-contract";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  GitCommitVerticalIcon,
  GitPullRequestIcon,
  GlobeIcon,
  MessageCircleIcon,
  NetworkIcon,
  ScrollTextIcon,
  SendIcon,
  SquareTerminalIcon,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  CheckTiming,
  CommandProgress,
  commandLabel,
  DraftWarning,
  SetupIssue,
  setupStatus,
  UncertainIssue,
  uncertainStatus,
} from "@/components/command-progress";
import { JiraLogo } from "@/components/jira-logo";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatClock, formatDuration } from "@/lib/format";
import type { CommandItem, ToolItem } from "@/lib/timeline";
import { toolLabel, workLabel } from "@/lib/tool-labels";
import { cn } from "@/lib/utils";

export function Row({
  at,
  children,
  className,
}: {
  at?: string | undefined;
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

export function Output({ text }: { text: string }) {
  return (
    <pre className="mt-1.5 max-h-72 overflow-auto bg-card p-2.5 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap">
      {text.trimEnd()}
    </pre>
  );
}

/** A disclosure line: a chevron that turns, a summary, and what opens under it. */
export function Disclosure({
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

/** One quiet line with an icon, which may open to more. */
export function ActivityLine({
  icon: Icon,
  label,
  live = false,
  warning,
  children,
}: {
  icon: LucideIcon;
  label: string;
  live?: boolean;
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

/**
 * Whether something went wrong that the agent cannot see to by itself, such as a failed box.
 * A command that exited with an error, timed out or is not installed is an answer to the agent.
 */
const broke = ({ result }: CommandItem) =>
  !!result?.failure && !["start", "timeout"].includes(result.failure);

function commandStatus(item: CommandItem, folded: boolean) {
  const { result } = item;
  if (!result) return folded ? "Did not finish" : commandLabel(item);
  if (!result.failure) return item.edits ? "Edited" : "Exit " + result.exitCode;
  return {
    checkout: "Checkout failed",
    restore: "Could not restore draft",
    edit: "Edit failed",
    setup: setupStatus(result.setupFailure),
    infrastructure:
      result.boxFailure === "unreachable" ? "Code host did not respond" : "Box failed",
    timeout: "Timed out",
    start: "Could not start",
    access: "Access unavailable",
    uncertain: uncertainStatus(result),
    cancelled: "Cancelled",
    expired: "Wait expired",
  }[result.failure];
}

/** In folded work, the parent shows draft warnings and an unfinished command is no longer live. */
export function Command({ item, folded = false }: { item: CommandItem; folded?: boolean }) {
  const { operation, sha, headSha, result } = item;
  const failure = result?.failure;
  const failed = broke(item);
  const passed = result && !failure && result.exitCode === 0;
  const Icon = failed ? CircleXIcon : passed ? CircleCheckIcon : SquareTerminalIcon;
  const output =
    (result &&
      (!item.output || result.truncated) &&
      [result.stdout, result.stderr].filter(Boolean).join("\n")) ||
    item.output;
  return (
    <Row>
      <Disclosure
        className="min-w-0 text-xs text-muted-foreground hover:text-foreground"
        summary={
          <>
            <Icon
              className={cn(
                "h-lh w-4 shrink-0",
                failed ? "text-negative" : passed && "text-positive",
              )}
            />
            <span
              role={folded ? undefined : "status"}
              className={cn("shrink-0", !result && !folded && "shimmer")}
            >
              {commandStatus(item, folded)}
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
          {output && <Terminal text={output} />}
        </div>
      </Disclosure>
      {!folded && <DraftWarning changes={result?.changes} />}
    </Row>
  );
}

/** Unsaved edits need attention, so they stay visible when the commands are folded. */
export function FoldedDraftWarning({ commands }: { commands: CommandItem[] }) {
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

/** The icon of a call that reads as one plain line, with nothing of its own to open. */
function plainIcon({ name, summary }: ToolItem): LucideIcon | undefined {
  switch (name) {
    case "web_fetch":
      return GlobeIcon;
    case "jira_read":
    case "jira_propose":
      return JiraLogo;
    // Analyst requests have no public arguments or output to expand.
    case "ask_codebase_analyst":
      return NetworkIcon;
    // What one agent wrote to another is read in the chat it was sent to.
    case "message_agent":
    case "message_parent":
      return SendIcon;
    // The check that a chat about a request begins with, and the replies it drafts there.
    case "open_request":
      return GitPullRequestIcon;
    case "propose_reply":
      return MessageCircleIcon;
    // Its result is in the answer.
    case "carry_out":
      return summary === "jira" ? JiraLogo : summary === "skill" ? ScrollTextIcon : SendIcon;
    // Its link is under the answer.
    case "offer_publication":
      return /request$/.test(summary) ? GitPullRequestIcon : GitCommitVerticalIcon;
    // The text of a skill is in the answer.
    case "propose_skill":
    case "read_skill":
      return ScrollTextIcon;
    default:
      return undefined;
  }
}

/** What such a line says besides what the agent does. */
function plainDetail({ name, summary }: ToolItem) {
  if (name === "web_fetch") return /^Fetch ([^\s/?#@]+)$/.exec(summary)?.[1];
  return name === "propose_skill" || name === "read_skill" ? summary : undefined;
}

function ToolLine({ item, live }: { item: ToolItem; live: boolean }) {
  const { result } = item;
  const icon = plainIcon(item);
  if (icon) {
    const running = live && !result;
    const label = [toolLabel([item], running), plainDetail(item)].filter(Boolean).join(" · ");
    return <ActivityLine icon={icon} label={label} live={running} />;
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

/** Tool calls as one line, with a row for each one click away. */
export function ToolRun({ tools, live = false }: { tools: ToolItem[]; live?: boolean }) {
  if (tools.length === 1 && plainIcon(tools[0]!)) return <ToolLine item={tools[0]!} live={live} />;
  const running = live ? tools.filter((tool) => !tool.result) : [];
  return (
    <ActivityLine
      icon={SquareTerminalIcon}
      label={toolLabel(running.length ? running : tools, !!running.length)}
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
 * that is still running, or that its box failed, stays in view below it.
 */
export function WorkRun({
  rows,
  live,
  folded,
}: {
  rows: (ToolItem | CommandItem)[];
  live: boolean;
  folded: boolean;
}) {
  const last = rows.at(-1);
  const shown = last?.kind === "execution" && (!last.result || broke(last)) ? last : undefined;
  const rest = shown ? rows.slice(0, -1) : rows;
  const tools = rest.filter((row) => row.kind === "tool");
  const commands = rest.filter((row) => row.kind === "execution");
  const running = live ? tools.findLast((tool) => !tool.result) : undefined;
  const failed = commands.filter(broke).length;
  return (
    <>
      {rest.length > 0 && (
        <Row>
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
