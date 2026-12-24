import type { TaskDetailDto, TaskDto } from "@af/core/api-contract";
import { ChevronRightIcon, CornerLeftUpIcon, CpuIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Link, useInRouterContext } from "react-router";
import { AgentShape } from "@/components/agent-shape";
import { Markdown } from "@/components/markdown";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ARRIVING, useArrivals } from "@/hooks/use-arrivals";
import { useActiveChats, useLiveRow } from "@/hooks/use-tasks";
import type { SpawnedAgent, TimelineItem } from "@/lib/activity";
import { AGENT_STATUS, agentStatus, reportPreview, type KnownAgent } from "@/lib/agents";
import { formatClock } from "@/lib/format";
import { EFFORT_LABELS, modelName } from "@/lib/models";
import { cn } from "@/lib/utils";

/**
 * What the open chat knows of the sub-agents it started: who they are, and how each was
 * doing when that was last read. The list's own row says it fresher, where it has one.
 */
export const KnownAgents = createContext<readonly KnownAgent[]>([]);

/** A chat as a link. Outside the app's router it is an ordinary one. */
export function ChatLink({ id, ...props }: { id: string } & Omit<ComponentProps<"a">, "href">) {
  const to = `/c/${id}`;
  return useInRouterContext() ? <Link to={to} {...props} /> : <a href={to} {...props} />;
}

/** A sub-agent as it is now: the list's row first, then what its chat's details said. */
function useAgent(taskId: string | undefined) {
  const row = useLiveRow(taskId);
  const agents = useContext(KnownAgents);
  const known = taskId === undefined ? undefined : agents.find((a) => a.taskId === taskId);
  const status = row?.status ?? known?.status;
  return {
    title: row?.title ?? known?.title,
    status,
    /** Put away, so there is no chat left to open. */
    archived: !row && known?.archived === true,
    line:
      !row && known?.archived
        ? "Archived"
        : row
          ? agentStatus(row)
          : status
            ? AGENT_STATUS[status]
            : undefined,
  };
}

/** Where a row leads: its sub-agent's chat, or nowhere once that is archived. */
function AgentRow({
  taskId,
  archived,
  className,
  ...props
}: { taskId: string; archived: boolean } & ComponentProps<"a">) {
  if (archived) return <div className={className}>{props.children}</div>;
  return (
    <ChatLink
      id={taskId}
      className={cn(
        className,
        "outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
      )}
      {...props}
    />
  );
}

/** What the service said in its first sentence. The rest is advice for the agent that asked. */
const firstSentence = (text: string | undefined) => text?.match(/^.*?[.!?](?=\s|$)/s)?.[0];

/** One sub-agent where it was started: its shape and its name, which leads to its chat. */
function StartedAgent({ spawned }: { spawned: SpawnedAgent }) {
  const { agent } = spawned;
  const { title, archived } = useAgent(agent?.taskId);
  if (!agent) return <span className="shimmer">{spawned.name}</span>;
  return (
    <AgentRow
      taskId={agent.taskId}
      archived={archived}
      title={agent.model && modelName(agent.model)}
      className={cn(
        "flex min-w-0 items-center gap-1.5",
        !archived && "underline-offset-4 hover:text-foreground hover:underline",
      )}
    >
      <AgentShape ordinal={agent.ordinal} className="size-3.5" />
      <span className="min-w-0 truncate">{title ?? agent.name}</span>
    </AgentRow>
  );
}

/**
 * Where a chat started sub-agents: one quiet line that names them. How each is doing is
 * said at the end of the chat while it works, and by its report after that.
 */
export function StartedAgents({ agents, live }: { agents: SpawnedAgent[]; live: boolean }) {
  // One still on its way when the turn ended never started.
  const failed = agents.filter(({ agent, failed }) => failed || (!agent && !live));
  const started = agents.filter((spawned) => !failed.includes(spawned));
  return (
    <div className="grid grid-cols-1 gap-1 text-sm text-muted-foreground">
      {started.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span>{started.some(({ agent }) => agent) ? "Started" : "Starting"}</span>
          <ul aria-label="Started sub-agents" className="contents">
            {started.map((spawned) => (
              <li key={spawned.seq} className="min-w-0 motion-safe:animate-reveal">
                <StartedAgent spawned={spawned} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {failed.map((spawned) => (
        <p key={spawned.seq} className="text-xs wrap-anywhere">
          <span className="text-negative">Couldn’t start {spawned.name}.</span>{" "}
          {firstSentence(spawned.error)}
        </p>
      ))}
    </div>
  );
}

function WorkingAgent({ agent }: { agent: KnownAgent }) {
  const { title, status, line } = useAgent(agent.taskId);
  const running = status === "running";
  return (
    <ChatLink
      id={agent.taskId}
      title={agent.model && modelName(agent.model)}
      className="flex min-h-7 w-fit max-w-full min-w-0 items-center gap-2 underline-offset-4 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
    >
      <AgentShape ordinal={agent.ordinal} working={running} />
      <span className="max-w-[60%] min-w-0 shrink-0 truncate">{title ?? agent.name}</span>
      <span className={cn("min-w-0 truncate text-muted-foreground", running && "shimmer")}>
        {line}
      </span>
    </ChatLink>
  );
}

/**
 * The sub-agents still at work, at the end of the chat that started them, each with what it
 * is doing right now. They stay there after the chat has answered. One that is done leaves,
 * since its report says the rest.
 */
export function WorkingAgents({
  agents,
  onGrew,
}: {
  agents: readonly KnownAgent[];
  /** Called when lines were added, so a reader at the end of the chat stays there. */
  onGrew?: (() => void) | undefined;
}) {
  const active = useActiveChats(agents.map(({ taskId, status }) => ({ id: taskId, status })));
  const working = agents.filter((agent) => active.has(agent.taskId));
  const arrival = useArrivals(working.map((agent) => agent.taskId));
  const count = working.length;
  useLayoutEffect(() => {
    if (count) onGrew?.();
  }, [count, onGrew]);
  if (!count) return null;
  return (
    <ul aria-label="Working sub-agents" className="grid grid-cols-1 text-sm">
      {working.map((agent) => {
        const { arriving, props } = arrival(agent.taskId);
        return (
          <li
            key={agent.taskId}
            className={cn("min-w-0", arriving && "motion-safe:animate-rise")}
            {...props}
          >
            <WorkingAgent agent={agent} />
          </li>
        );
      })}
    </ul>
  );
}

const SENT = { completed: "reported", failed: "failed", cancelled: "stopped" } as const;

/**
 * What a sub-agent sent back to the chat that started it, under its own name and never as
 * the person's message. A long report shows how it opens, with the rest a click away.
 */
export function AgentReport({ item }: { item: Extract<TimelineItem, { kind: "agentMessage" }> }) {
  const { from, report, note, text } = item;
  const [open, setOpen] = useState(false);
  const { title, archived } = useAgent(from.taskId);
  const preview = reportPreview(text);
  const sent = report ? SENT[report.outcome] : note ? "sent a message" : "asked";
  return (
    <article
      aria-label={`${title ?? from.name} ${sent}`}
      className="grid grid-cols-1 gap-1.5 border bg-card px-3 py-2.5 text-xs"
    >
      <header className="flex min-w-0 items-center gap-2 text-muted-foreground">
        <AgentShape ordinal={from.ordinal} />
        <AgentRow
          taskId={from.taskId}
          archived={archived}
          className={cn(
            "min-w-0 truncate font-medium text-foreground",
            !archived && "underline-offset-4 hover:underline",
          )}
        >
          {title ?? from.name}
        </AgentRow>
        <span className={cn("shrink-0", report?.outcome === "failed" && "text-negative")}>
          {sent}
        </span>
        <time dateTime={item.at} className="ml-auto shrink-0 font-mono text-[0.6875rem]">
          {formatClock(item.at).slice(0, 5)}
        </time>
      </header>
      {preview ? (
        <Collapsible open={open} onOpenChange={setOpen} className="grid grid-cols-1 gap-1">
          {!open && <p className="line-clamp-2 wrap-anywhere">{preview}</p>}
          <CollapsibleContent>
            <Markdown text={text} />
          </CollapsibleContent>
          <CollapsibleTrigger className="w-fit items-center gap-1 py-0.5 text-muted-foreground hover:text-foreground">
            {open ? "Show less" : "Show more"}
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
            />
          </CollapsibleTrigger>
        </Collapsible>
      ) : (
        <Markdown text={text} />
      )}
    </article>
  );
}

/** One sub-agent in the details. What it is doing while it works is said in the chat. */
function ListedAgent({ agent }: { agent: KnownAgent }) {
  const { title, status, line } = useAgent(agent.taskId);
  const running = status === "running";
  return (
    <ChatLink
      id={agent.taskId}
      className="flex min-h-8 min-w-0 items-center gap-2.5 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {/* As wide as the icons of the facts above it, so the names line up. */}
      <span className="grid size-4 shrink-0 place-items-center">
        <AgentShape ordinal={agent.ordinal} working={running} />
      </span>
      <span className="min-w-0 flex-1 truncate">{title ?? agent.name}</span>
      {!running && line && (
        <span
          className={cn("max-w-[55%] shrink-0 truncate", status === "failed" && "text-negative")}
        >
          {line}
        </span>
      )}
    </ChatLink>
  );
}

/**
 * The sub-agents a chat started, listed with its details: one quiet line each. New ones
 * open up in turn, as `arrival` has them.
 */
export function AgentsSection({
  agents,
  arrival,
}: {
  agents: readonly KnownAgent[];
  arrival: ReturnType<typeof useArrivals>;
}) {
  return (
    <section aria-label="Sub-agents" className="w-full pt-1 [&:not(:first-child)]:mt-2">
      <h2 className="mb-1 font-medium text-muted-foreground/70">Sub-agents</h2>
      <ul>
        {agents.map((agent) => {
          const { arriving, props } = arrival(agent.taskId);
          return (
            <li key={agent.taskId} className={cn(arriving && ARRIVING)} {...props}>
              <ListedAgent agent={agent} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One line of a sub-agent's own details, laid out like the facts listed above it. */
function AgentFact({
  label,
  icon,
  children,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div title={label} className="flex min-h-8 min-w-0 items-center gap-2.5">
      <dt className="flex shrink-0 items-center">
        <span className="grid size-4 shrink-0 place-items-center">{icon}</span>
        <span className="sr-only">{label}</span>
      </dt>
      <dd className="flex min-w-0 flex-1 items-center">{children}</dd>
    </div>
  );
}

/**
 * What a sub-agent's chat says of itself in its details: the name the main chat knows it
 * by, with its shape, the chat that started it, and what it runs on.
 */
export function AgentFacts({ task }: { task: TaskDto & Pick<TaskDetailDto, "parent"> }) {
  const { agent } = task;
  // The list knows the main chat's title before this chat's own details have arrived.
  const listed = useLiveRow(agent?.parentId);
  if (!agent) return null;
  const parent = task.parent?.title ?? listed?.title ?? "Main chat";
  return (
    <section
      aria-label="Sub-agent"
      className="w-full pt-1 text-muted-foreground [&:not(:first-child)]:mt-2"
    >
      <h2 className="mb-1 font-medium text-muted-foreground/70">Sub-agent</h2>
      <dl className="grid grid-cols-1">
        <AgentFact label="Name" icon={<AgentShape ordinal={agent.ordinal} />}>
          <span className="min-w-0 truncate">{agent.name}</span>
        </AgentFact>
        <AgentFact
          label="Started by"
          icon={<CornerLeftUpIcon aria-hidden="true" className="size-4 shrink-0" />}
        >
          <ChatLink
            id={agent.parentId}
            title={parent}
            className="min-w-0 truncate outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          >
            {parent}
          </ChatLink>
        </AgentFact>
        {task.model && (
          <AgentFact
            label="Model"
            icon={<CpuIcon aria-hidden="true" className="size-4 shrink-0" />}
          >
            <span className="min-w-0 truncate">
              {modelName(task.model)}
              {task.effort && ` · ${EFFORT_LABELS[task.effort]}`}
            </span>
          </AgentFact>
        )}
      </dl>
    </section>
  );
}
