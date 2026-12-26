/** What an agent did, as rows of the timeline: its tool calls, edits and commands. */
import { boxExplanation } from "@af/core/api-contract";
import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, type ReactNode } from "react";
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
import { Thinking } from "@/components/thinking";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatClock, formatDuration } from "@/lib/format";
import type { CommandItem, ToolItem } from "@/lib/timeline";
import { detailOf, readsSeveral, stepLabel, toolLabel, workLabel } from "@/lib/tool-labels";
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
    <pre
      tabIndex={0}
      aria-label="Output"
      className="mt-1.5 max-h-72 overflow-auto overscroll-contain bg-card p-2.5 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap wrap-anywhere"
    >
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
  boxed = false,
  children,
}: {
  /** Tool calls have none, so that they line up with the text around them. */
  icon?: LucideIcon;
  label: string;
  live?: boolean;
  warning?: string | undefined;
  /** What opens has a box of its own, so it needs no line beside it. */
  boxed?: boolean;
  children?: ReactNode;
}) {
  const summary = (
    <>
      {Icon && <Icon className="size-4 shrink-0" />}
      <span
        role={live ? "status" : undefined}
        className={cn("min-w-0 truncate", live && "shimmer")}
      >
        {label}
      </span>
      {warning && <span className="shrink-0 text-negative">{warning}</span>}
    </>
  );
  const style = "flex min-w-0 items-center gap-1.5 py-1 text-sm text-muted-foreground";
  if (!children) return <div className={style}>{summary}</div>;
  return (
    <Collapsible>
      <CollapsibleTrigger className={cn(style, "max-w-full hover:text-foreground")}>
        {summary}
        <ChevronRightIcon className="size-3.5 shrink-0 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div
          className={cn(
            "my-1 grid grid-cols-1 gap-2",
            !boxed && "ml-2 border-l border-input py-1 pl-3",
          )}
        >
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The steps of a run in a box, one to a row. */
export function Steps({ label = "Steps", children }: { label?: string; children: ReactNode }) {
  return (
    <ol aria-label={label} className="min-w-0 divide-y border">
      {children}
    </ol>
  );
}

/** A line that says what was done, which may open to how. In the box of a run it is a row. */
function Step({
  summary,
  open = false,
  row = true,
  children,
}: {
  summary: ReactNode;
  /** Open from the start. */
  open?: boolean;
  row?: boolean;
  children?: ReactNode;
}) {
  const style = cn(
    "flex w-full min-w-0 items-center gap-1.5 text-sm text-muted-foreground",
    row ? "px-3 py-2" : "py-1",
  );
  if (!children) return <div className={style}>{summary}</div>;
  return (
    <Collapsible defaultOpen={open}>
      <CollapsibleTrigger className={cn(style, "hover:text-foreground")}>
        {summary}
        <ChevronRightIcon className="size-3.5 shrink-0 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={cn("pb-3 text-xs", row && "px-3")}>{children}</div>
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
  if (!result.failure)
    return item.edits ? "Edited" : result.exitCode === 0 ? "Ran" : "Exit " + result.exitCode;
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

/** What the agent is at, for the line that says so. */
function runningLabel(item: CommandItem) {
  const running = item.phase === "running" && !item.draftStep && !item.edits;
  return running ? "Running " + item.operation.command : commandLabel(item);
}

/** In folded work, the parent shows draft warnings and an unfinished command is no longer live. */
export function Command({
  item,
  folded = false,
  row = false,
  open = false,
}: {
  item: CommandItem;
  folded?: boolean;
  /** One of the steps in the box of a run. */
  row?: boolean;
  open?: boolean;
}) {
  const { operation, sha, headSha, result } = item;
  const failure = result?.failure;
  const failed = broke(item);
  const output =
    (result &&
      (!item.output || result.truncated) &&
      [result.stdout, result.stderr].filter(Boolean).join("\n")) ||
    item.output;
  const summary = (
    <>
      <span
        role={folded || row ? undefined : "status"}
        className={cn("shrink-0", failed && "text-negative", !result && !folded && "shimmer")}
      >
        {commandStatus(item, folded)}
      </span>
      {/* While it runs, the status is enough. The command itself is one click away. */}
      {(result || folded || row) && (
        <span className="min-w-0 truncate text-foreground">
          {item.edits
            ? item.edits.map((e) => e.path).join(", ")
            : (item.baseline ? "Base · " : "") + operation.command}
        </span>
      )}
      {!!result?.durationMs && !failure && (
        <span className="shrink-0 tabular-nums">{formatDuration(result.durationMs)}</span>
      )}
    </>
  );
  const details = (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <code className="border p-2.5 whitespace-pre-wrap wrap-anywhere">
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
  );
  const step = (
    <Step summary={summary} open={open} row={row}>
      {details}
    </Step>
  );
  if (row) return step;
  return (
    <Row>
      {step}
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

/**
 * Calls that say all there is to say in their line: what they return is not for people, or is
 * shown elsewhere, such as in the answer or in the chat a message was sent to.
 */
const PLAIN = new Set([
  "web_fetch",
  "jira_read",
  "jira_propose",
  "ask_codebase_analyst",
  "message_agent",
  "message_parent",
  "open_request",
  "propose_reply",
  "carry_out",
  "offer_publication",
  "propose_skill",
  "read_skill",
]);

/** What such a line says besides what the agent does. */
function plainDetail({ name, summary }: ToolItem) {
  if (name === "web_fetch") return /^Fetch ([^\s/?#@]+)$/.exec(summary)?.[1];
  return name === "propose_skill" || name === "read_skill" ? summary : undefined;
}

/** What a call was given, then what came of it. */
function ToolDetails({ item }: { item: ToolItem }) {
  const { path, query, repository, startLine, endLine } = detailOf(item);
  const { output, error } = item.result ?? {};
  const given = Object.entries(
    item.detail
      ? {
          query,
          path,
          lines: startLine || endLine ? `${startLine ?? 1}–${endLine ?? "end"}` : undefined,
          repository,
        }
      : // Older calls only have the one line.
        { input: item.summary },
  ).filter(([, value]) => value);
  return (
    <>
      <div className="border p-2.5 font-mono text-[0.6875rem] leading-relaxed">
        <p className="font-medium wrap-anywhere">{item.name}</p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
          {given.map(([name, value]) => (
            <Fragment key={name}>
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="whitespace-pre-wrap wrap-anywhere">{value}</dd>
            </Fragment>
          ))}
        </dl>
      </div>
      {error && <p className="mt-2 text-muted-foreground">{error}</p>}
      {output && <Output text={output} />}
    </>
  );
}

/** Failures and timings are routine for agents, so the row shows neither. What failed is inside. */
function ToolStep({
  item,
  live,
  several,
  open,
}: {
  item: ToolItem;
  live: boolean;
  /** The run reads several repositories, so each row names its own. */
  several: boolean;
  open: boolean;
}) {
  const { detail, result } = item;
  const running = live && !result;
  const { said, subject, rest } = stepLabel(item, running);
  const repository = several && detailOf(item).repository?.split("/").at(-1);
  const more = !PLAIN.has(item.name) && (detail?.repository || result?.output || result?.error);
  return (
    <Step
      open={open}
      summary={
        <span
          className={cn(
            "min-w-0 truncate group-aria-expanded/trigger:whitespace-normal group-aria-expanded/trigger:wrap-anywhere",
            running && "shimmer",
          )}
        >
          {said}
          {subject && (
            <>
              {" "}
              <span className="ml-0.5 text-foreground">{subject}</span>
            </>
          )}
          {rest && " " + rest}
          {repository && " · " + repository}
        </span>
      }
    >
      {more && <ToolDetails item={item} />}
    </Step>
  );
}

/** Tool calls as one line, with a row for each one click away. */
export function ToolRun({ tools, live = false }: { tools: ToolItem[]; live?: boolean }) {
  const [first] = tools;
  if (tools.length === 1 && PLAIN.has(first!.name)) {
    const running = live && !first!.result;
    const label = [toolLabel(tools, running), plainDetail(first!)].filter(Boolean).join(" · ");
    return <ActivityLine label={label} live={running} />;
  }
  const running = live ? tools.filter((tool) => !tool.result) : [];
  return (
    <ActivityLine
      label={toolLabel(running.length ? running : tools, !!running.length)}
      live={!!running.length}
      boxed
    >
      <WorkSteps rows={tools} live={live} />
    </ActivityLine>
  );
}

/** Every step of a run. When it is the only one, it is open: the line above already told it. */
export function WorkSteps({
  rows,
  live = false,
}: {
  rows: (ToolItem | CommandItem)[];
  live?: boolean;
}) {
  const several = readsSeveral(rows.filter((row) => row.kind === "tool"));
  const open = rows.length === 1;
  return (
    <Steps>
      {rows.map((row) => (
        <li key={row.seq} className="min-w-0">
          {row.kind === "execution" ? (
            <Command item={row} folded={!live} row open={open} />
          ) : (
            <ToolStep item={row} live={live} several={several} open={open} />
          )}
        </li>
      ))}
    </Steps>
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
            label={running ? toolLabel([running], true) : workLabel(tools, commands)}
            live={!!running}
            warning={failed ? failed + " failed" : undefined}
            boxed
          >
            <WorkSteps rows={rest} live={live} />
          </ActivityLine>
          <FoldedDraftWarning commands={commands} />
        </Row>
      )}
      {shown && <Command item={shown} folded={folded} />}
    </>
  );
}

/**
 * What the agent is doing right now, or that it is thinking, and how it got there one click away.
 * The steps move up into the rows above once the agent says something after them.
 */
export function Working({
  rows,
  children,
}: {
  rows: (ToolItem | CommandItem)[];
  /** Beside the label, such as how long it has taken. */
  children?: ReactNode;
}) {
  const running = rows.filter((row) => !row.result);
  const command = running.findLast((row) => row.kind === "execution");
  const tools = running.filter((row) => row.kind === "tool");
  const label = command ? runningLabel(command) : tools.length ? toolLabel(tools, true) : undefined;
  const commands = rows.filter((row) => row.kind === "execution");
  const failed = commands.filter(broke).length;
  const summary = (
    <>
      <Thinking className="text-sm" {...(label && { label })} />
      {children}
      {failed > 0 && <span className="shrink-0 text-negative">{failed} failed</span>}
    </>
  );
  const style = "flex max-w-full min-w-0 items-center gap-2 py-1 text-sm text-muted-foreground";
  if (!rows.length) return <div className={style}>{summary}</div>;
  return (
    <>
      <Collapsible>
        <CollapsibleTrigger className={cn(style, "hover:text-foreground")}>
          {summary}
          <ChevronRightIcon className="size-3.5 shrink-0 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="my-1">
            <WorkSteps rows={rows} live />
          </div>
        </CollapsibleContent>
      </Collapsible>
      <FoldedDraftWarning commands={commands} />
    </>
  );
}
