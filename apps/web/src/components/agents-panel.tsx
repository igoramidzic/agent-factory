import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon, SquareIcon } from "lucide-react";
import { useMemo } from "react";
import { notice } from "@/lib/notice";
import { AgentShape } from "@/components/agent-shape";
import { KnownAgents, MainChat, useAgentsNow } from "@/components/agents";
import { Request } from "@/components/task-view";
import { FROM_MAIN_CHAT, RequesterMessage } from "@/components/message";
import { Timeline } from "@/components/timeline";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useFollowLatest } from "@/hooks/use-follow-latest";
import { useFoundMessage } from "@/hooks/use-found-message";
import { useNow } from "@/hooks/use-now";
import { useTaskEvents } from "@/hooks/use-task-events";
import { useTask } from "@/hooks/use-tasks";
import { buildTimeline } from "@/lib/timeline";
import {
  AGENT_STATUS,
  agentStatus,
  plainLine,
  type AgentNews,
  type AgentStage,
  type KnownAgent,
} from "@/lib/agents";
import { errorMessage, formatAge } from "@/lib/format";
import { EFFORT_LABELS, modelName } from "@/lib/models";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";
import { cn } from "@/lib/utils";

type AgentNow = ReturnType<typeof useAgentsNow>[number];

/** How the list groups them: those still at it first, then how the rest ended. */
const GROUPS: readonly { label: string; stages: readonly AgentStage[] }[] = [
  { label: "Working", stages: ["working", "started", "starting"] },
  { label: "Done", stages: ["finished"] },
  { label: "Failed", stages: ["failed"] },
  { label: "Stopped", stages: ["stopped"] },
];

/** One sub-agent in the list: its mark and name, when it was last heard of, and what it said. */
function AgentEntry({
  agent,
  news,
  now,
  onOpen,
}: {
  agent: AgentNow;
  news: AgentNews | undefined;
  now: number;
  onOpen: () => void;
}) {
  const { row, status } = agent;
  const done = agent.stage !== "working" && agent.stage !== "started";
  const at = done ? (row?.finishedAt ?? news?.at) : (row?.startedAt ?? news?.at);
  // A finished one's answer went to the chat that started it, which is where it is read from.
  const said =
    (done && news?.report && plainLine(news.report)) ||
    (row ? agentStatus(row) : status ? AGENT_STATUS[status] : "Started");
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <AgentShape
        chatId={agent.chatId}
        ordinal={agent.ordinal}
        working={agent.working}
        className="size-6"
      />
      <span className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
        <span className="flex min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-sm">{agent.title}</span>
          {at && (
            <time dateTime={at} className="shrink-0 text-muted-foreground">
              {formatAge(at, now)}
            </time>
          )}
        </span>
        <span
          title={said}
          className={cn(
            "truncate",
            agent.stage === "failed" ? "text-negative" : "text-muted-foreground",
            agent.working && "shimmer",
          )}
        >
          {said}
        </span>
      </span>
    </button>
  );
}

/** A chat's sub-agents, grouped by how far along they are. Each opens its own chat. */
function AgentList({
  agents,
  news,
  onOpen,
}: {
  agents: readonly AgentNow[];
  news: ReadonlyMap<string, AgentNews>;
  onOpen: (agentId: string) => void;
}) {
  const now = useNow(30_000);
  if (!agents.length)
    return <p className="p-5 text-muted-foreground">This chat has started no sub-agents.</p>;
  return (
    <div className="panel-scroll h-full overflow-y-auto px-2 pt-4 pb-8">
      {GROUPS.map(({ label, stages }) => {
        const those = agents.filter((agent) => stages.includes(agent.stage));
        if (!those.length) return null;
        const heading = `${label} · ${those.length}`;
        return (
          <section key={label} aria-label={heading} className="mb-4 last:mb-0">
            <h2 className="mb-1 px-3 text-muted-foreground">{heading}</h2>
            <ul>
              {those.map((agent) => (
                <li key={agent.taskId}>
                  <AgentEntry
                    agent={agent}
                    news={news.get(agent.taskId)}
                    now={now}
                    onOpen={() => onOpen(agent.taskId)}
                  />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/**
 * One sub-agent's chat, to read: the brief it was given, its work and what it answered. It
 * takes messages only from the chat that started it, so there is nothing to write in.
 */
function AgentChat({ agent, onBack }: { agent: AgentNow; onBack: () => void }) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const id = agent.taskId;
  const task = useTask(id);
  const feed = useTaskEvents(id);
  const items = useMemo(() => buildTimeline(feed.events), [feed.events]);
  const about = task.data ?? agent.row;
  const status = agent.status ?? about?.status;
  const live = status === "running" || status === "queued";
  const follow = useFollowLatest(feed.loading ? 0 : feed.events.length + 1, live);
  useFoundMessage(id, !feed.loading, follow);
  const cancel = useMutation({
    mutationFn: () => client.cancel(id),
    onSuccess: (stopped) => applyTaskChange(queryClient, { kind: "upsert", task: stopped }),
    onError: (error) => notice.failure(error),
  });
  const model = about?.model ?? agent.model;
  const effort = about?.effort ?? agent.effort;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-input px-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="All sub-agents"
          title="All sub-agents"
          className="text-muted-foreground"
          onClick={onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <AgentShape
          chatId={agent.chatId}
          ordinal={agent.ordinal}
          working={agent.working}
          className="size-5"
        />
        <h2 title={agent.title} className="min-w-0 flex-1 truncate text-sm font-medium">
          {agent.title}
        </h2>
        {model && (
          <span className="max-w-[45%] shrink-0 truncate px-1 text-muted-foreground">
            {modelName(model)}
            {effort && ` · ${EFFORT_LABELS[effort]}`}
          </span>
        )}
        {live && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={cancel.isPending || task.data?.cancelling === true}
            onClick={() => cancel.mutate()}
          >
            <SquareIcon data-icon="inline-start" /> Stop
          </Button>
        )}
      </div>
      <div
        ref={follow.history}
        data-slot="task-history"
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
      >
        {feed.loading && (
          <p role="status" className="sr-only">
            Loading activity…
          </p>
        )}
        <div
          role="region"
          aria-label={`${agent.title}, read-only`}
          className={cn(
            "mx-auto grid w-full max-w-3xl grid-cols-1 content-start gap-3 px-5 pt-4 pb-8 text-sm wrap-anywhere",
            // Blank until its history is there, then it fades in as one.
            feed.loading ? "invisible" : "motion-safe:animate-reveal",
          )}
        >
          {about?.prompt && (
            <RequesterMessage
              at={about.createdAt}
              seq={0}
              copy={<p>{about.prompt}</p>}
              requester={FROM_MAIN_CHAT}
            >
              <Request text={about.prompt} />
            </RequesterMessage>
          )}
          {(task.error || feed.error) && (
            <Alert variant="destructive">
              <AlertDescription>{feed.error ?? errorMessage(task.error)}</AlertDescription>
            </Alert>
          )}
          {feed.loading ? null : items.length === 0 && !live ? (
            !feed.error && <p className="text-xs text-muted-foreground">No activity yet.</p>
          ) : (
            <Timeline items={items} live={live} />
          )}
        </div>
      </div>
    </div>
  );
}

function Shown({
  agents,
  news,
  selected,
  onSelect,
}: {
  agents: readonly KnownAgent[];
  news: ReadonlyMap<string, AgentNews>;
  selected: string | undefined;
  onSelect: (agentId: string | undefined) => void;
}) {
  const now = useAgentsNow(agents);
  const open = now.find((agent) => agent.taskId === selected);
  if (open) return <AgentChat key={open.taskId} agent={open} onBack={() => onSelect(undefined)} />;
  return <AgentList agents={now} news={news} onOpen={onSelect} />;
}

/**
 * The sub-agents a chat started, beside it: all of them listed, or the chat of the one
 * `selected`, which leads back to the list.
 */
export function AgentsPanel({
  chatId,
  ...props
}: {
  chatId: string;
  /** Those that still have a chat to open, oldest first. */
  agents: readonly KnownAgent[];
  /** What the chat's own events say of each. */
  news: ReadonlyMap<string, AgentNews>;
  selected: string | undefined;
  onSelect: (agentId: string | undefined) => void;
}) {
  return (
    <MainChat value={chatId}>
      <KnownAgents value={props.agents}>
        <Shown {...props} />
      </KnownAgents>
    </MainChat>
  );
}
