import type { TaskDetailDto, TaskDto } from "@af/core/api-contract";
import { CornerLeftUpIcon, CpuIcon } from "lucide-react";
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { Link, useInRouterContext } from "react-router";
import { AgentShape } from "@/components/agent-shape";
import { ARRIVING, type useArrivals } from "@/hooks/use-arrivals";
import { useLiveRow } from "@/hooks/use-tasks";
import type { SpawnedAgent, TimelineItem } from "@/lib/activity";
import { AGENT_STATUS, agentStatus, type KnownAgent } from "@/lib/agents";
import { EFFORT_LABELS, modelName } from "@/lib/models";
import { isActive } from "@/lib/task-list";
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

/**
 * One sub-agent where it was started: its shape, its name, which leads to its chat, and what
 * it is doing right now for as long as it is at work.
 */
function StartedAgent({ spawned }: { spawned: SpawnedAgent }) {
  const { agent } = spawned;
  const { title, status, archived, line } = useAgent(agent?.taskId);
  if (!agent)
    return (
      <span className="flex min-h-7 min-w-0 items-center gap-2">
        <span className="min-w-0 truncate">{spawned.name}</span>
        <span className="shimmer shrink-0">Starting</span>
      </span>
    );
  const running = status === "running";
  const active = !archived && status !== undefined && isActive({ status });
  return (
    <AgentRow
      taskId={agent.taskId}
      archived={archived}
      title={agent.model && modelName(agent.model)}
      className={cn(
        "flex min-h-7 w-fit max-w-full min-w-0 items-center gap-2",
        !archived && "underline-offset-4 hover:underline",
      )}
    >
      <AgentShape ordinal={agent.ordinal} working={running && active} />
      <span className="min-w-0 truncate text-foreground">{title ?? agent.name}</span>{" "}
      <span className={cn("min-w-0 truncate", running && active && "shimmer")}>
        {active ? line : "started"}
      </span>
    </AgentRow>
  );
}

/**
 * Where a chat started sub-agents: a quiet line for each, which stays at that point of the
 * conversation. It says what its sub-agent is doing until that is done.
 */
export function StartedAgents({ agents, live }: { agents: SpawnedAgent[]; live: boolean }) {
  // One still on its way when the turn ended never started.
  const failed = agents.filter(({ agent, failed }) => failed || (!agent && !live));
  const started = agents.filter((spawned) => !failed.includes(spawned));
  return (
    <div className="grid grid-cols-1 gap-1 text-sm text-muted-foreground">
      {started.length > 0 && (
        <ul aria-label="Started sub-agents" className="grid grid-cols-1">
          {started.map((spawned) => (
            <li key={spawned.seq} className="min-w-0 motion-safe:animate-reveal">
              <StartedAgent spawned={spawned} />
            </li>
          ))}
        </ul>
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

const SENT = { completed: "finished", failed: "failed", cancelled: "stopped" } as const;

/**
 * That a sub-agent finished, or wrote to the chat that started it. What it wrote is for that
 * chat's agent, so it is not repeated here: the line leads to the sub-agent's own chat.
 */
export function AgentNotice({ item }: { item: Extract<TimelineItem, { kind: "agentMessage" }> }) {
  const { from, report, note } = item;
  const { title, archived } = useAgent(from.taskId);
  const sent = report ? SENT[report.outcome] : note ? "sent a message" : "asked a question";
  return (
    <AgentRow
      taskId={from.taskId}
      archived={archived}
      className={cn(
        "flex min-h-7 w-fit max-w-full min-w-0 items-center gap-2 text-sm text-muted-foreground",
        !archived && "underline-offset-4 hover:underline",
      )}
    >
      <AgentShape ordinal={from.ordinal} />
      <span className="min-w-0 truncate text-foreground">{title ?? from.name}</span>{" "}
      <span className={cn("shrink-0", report?.outcome === "failed" && "text-negative")}>
        {sent}
      </span>
    </AgentRow>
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
