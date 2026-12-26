import type { AgentRef, TaskDetailDto, TaskDto } from "@af/core/api-contract";
import { CornerLeftUpIcon, CpuIcon } from "lucide-react";
import { createContext, Fragment, useContext, type ComponentProps, type ReactNode } from "react";
import { Link, useInRouterContext } from "react-router";
import { AgentShape } from "@/components/agent-shape";
import { useLiveRow, useLiveRows } from "@/hooks/use-tasks";
import type { SpawnedAgent, TimelineItem } from "@/lib/timeline";
import { agentsLine, agentsTally, agentStage, type KnownAgent } from "@/lib/agents";
import { EFFORT_LABELS, modelName } from "@/lib/models";
import { cn } from "@/lib/utils";

/**
 * What the open chat knows of the sub-agents it started: who they are, and how each was
 * doing when that was last read. The list's own row says it fresher, where it has one.
 */
export const KnownAgents = createContext<readonly KnownAgent[]>([]);

/** The ID of the chat whose sub-agents are named here, which decides the marks they wear. */
export const MainChat = createContext("");

/**
 * Shows a chat's sub-agents beside it: the one named, or all of them. Absent where there
 * is nowhere to show them, and then nothing said of a sub-agent can be opened.
 */
export const OpenAgents = createContext<((agentId?: string) => void) | null>(null);

/** A chat as a link. Outside the app's router it is an ordinary one. */
export function ChatLink({ id, ...props }: { id: string } & Omit<ComponentProps<"a">, "href">) {
  const to = `/c/${id}`;
  return useInRouterContext() ? <Link to={to} {...props} /> : <a href={to} {...props} />;
}

/** Sub-agents as they are now: the list's row first, then what the chat's details said. */
export function useAgentsNow(refs: readonly AgentRef[]) {
  const rows = useLiveRows(refs.map((ref) => ref.taskId));
  const known = useContext(KnownAgents);
  const chatId = useContext(MainChat);
  return refs.map((ref, index) => {
    const row = rows[index];
    const last = known.find((agent) => agent.taskId === ref.taskId);
    const status = row?.status ?? last?.status;
    return {
      ...ref,
      chatId: row?.agent?.parentId ?? chatId,
      row,
      title: row?.title ?? last?.title ?? ref.name,
      status,
      stage: agentStage(status),
      /** Its mark fades only while it is at work. */
      working: status === "running",
      /** Put away, so there is no chat left to open. */
      archived: !row && last?.archived === true,
    };
  });
}

/** The marks of several sub-agents side by side, in the order they were started. */
function AgentMarks({
  agents,
  most = 8,
}: {
  agents: readonly { taskId: string; chatId: string; ordinal: number; working: boolean }[];
  most?: number;
}) {
  if (!agents.length) return null;
  const more = agents.length - most;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {agents.slice(0, most).map((agent) => (
        <AgentShape
          key={agent.taskId}
          chatId={agent.chatId}
          ordinal={agent.ordinal}
          working={agent.working}
        />
      ))}
      {more > 0 && <span>+{more}</span>}
    </span>
  );
}

/** A quiet line of the conversation, like the ones that say what the agent is doing. */
const LINE = "flex max-w-full min-w-0 items-center gap-2 py-1 text-xs text-muted-foreground";

/** A line about sub-agents. It opens them beside the chat where there is a way to. */
function AgentsLine({
  onOpen,
  children,
}: {
  onOpen: (() => void) | undefined;
  children: ReactNode;
}) {
  if (!onOpen) return <div className={LINE}>{children}</div>;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        LINE,
        "cursor-pointer text-left outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
      )}
    >
      {children}
    </button>
  );
}

/** What the service said in its first sentence. The rest is advice for the agent that asked. */
const firstSentence = (text: string | undefined) => text?.match(/^.*?[.!?](?=\s|$)/s)?.[0];

/**
 * Where a chat started sub-agents: their marks and one line that says who is through and
 * who is still at it. It stays at that point of the conversation, is brought up to date as
 * they finish, and opens them beside the chat.
 */
export function StartedAgents({ agents, live }: { agents: SpawnedAgent[]; live: boolean }) {
  // One still on its way when the turn ended never started.
  const failed = agents.filter(({ agent, failed }) => failed || (!agent && !live));
  const started = agents.filter((spawned) => !failed.includes(spawned));
  const now = useAgentsNow(started.flatMap(({ agent }) => (agent ? [agent] : [])));
  const open = useContext(OpenAgents);
  const parts = agentsLine(
    started.map((spawned) => {
      const agent = now.find((entry) => entry.taskId === spawned.agent?.taskId);
      return agent
        ? { name: agent.title, stage: agent.stage }
        : { name: spawned.name, stage: "starting" as const };
    }),
  );
  const openable = now.filter((agent) => !agent.archived);
  return (
    <div className="grid grid-cols-1 justify-items-start text-muted-foreground">
      {started.length > 0 && (
        <AgentsLine
          onOpen={
            open && openable.length
              ? () => open(openable.length === 1 ? openable[0]!.taskId : undefined)
              : undefined
          }
        >
          <AgentMarks agents={now} />
          <span
            data-slot="agents-line"
            title={parts.map((part) => part.text).join(", ")}
            className="min-w-0 truncate"
          >
            {parts.map((part, index) => (
              <Fragment key={part.stage}>
                {index > 0 && ", "}
                <span
                  className={cn(
                    part.stage === "failed" && "text-negative",
                    part.stage === "starting" && "shimmer",
                  )}
                >
                  {part.text}
                </span>
              </Fragment>
            ))}
          </span>
        </AgentsLine>
      )}
      {failed.map((spawned) => (
        <p key={spawned.seq} className="py-1 text-xs wrap-anywhere">
          <span className="text-negative">Couldn’t start {spawned.name}.</span>{" "}
          {firstSentence(spawned.error)}
        </p>
      ))}
    </div>
  );
}

const SENT = { completed: "finished", failed: "failed", cancelled: "stopped" } as const;

/**
 * That a sub-agent wrote to the chat that started it. What it wrote is for that chat's
 * agent, so it is not repeated here: the line opens the sub-agent's own chat.
 */
export function AgentNotice({ item }: { item: Extract<TimelineItem, { kind: "agentMessage" }> }) {
  const { from, report, note } = item;
  const [agent] = useAgentsNow([from]);
  const open = useContext(OpenAgents);
  const sent = report ? SENT[report.outcome] : note ? "sent a message" : "asked a question";
  return (
    <AgentsLine onOpen={open && !agent!.archived ? () => open(from.taskId) : undefined}>
      <AgentShape chatId={agent!.chatId} ordinal={from.ordinal} />
      <span className="min-w-0 truncate">
        {agent!.title}{" "}
        <span className={cn(report?.outcome === "failed" && "text-negative")}>{sent}</span>
      </span>
    </AgentsLine>
  );
}

/**
 * The sub-agents a chat started, in its details: their marks and how many are at work or
 * done, in one line that opens them beside the chat.
 */
export function AgentsSection({
  agents,
  onOpen,
}: {
  agents: readonly KnownAgent[];
  onOpen?: (() => void) | undefined;
}) {
  const now = useAgentsNow(agents);
  const line = (
    <>
      <AgentMarks agents={now} most={6} />
      <span className="min-w-0 truncate">{agentsTally(now)}</span>
    </>
  );
  const style = "flex min-h-8 w-full min-w-0 items-center gap-2.5";
  return (
    <section aria-label="Sub-agents" className="w-full pt-1 [&:not(:first-child)]:mt-2">
      <h2 className="mb-1 font-medium text-muted-foreground/70">Sub-agents</h2>
      {onOpen ? (
        <button
          type="button"
          title="Show sub-agents"
          onClick={onOpen}
          className={cn(
            style,
            "cursor-pointer text-left outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
          )}
        >
          {line}
        </button>
      ) : (
        <div className={style}>{line}</div>
      )}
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
        <AgentFact
          label="Name"
          icon={<AgentShape chatId={agent.parentId} ordinal={agent.ordinal} />}
        >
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
