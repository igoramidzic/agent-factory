/**
 * Sub-agents: chats another chat's agent started. What is said of them, and which shape
 * each one wears. Pure: rows and events in, words out.
 */
import type { AgentRef, TaskDetailDto, TaskDto } from "@af/core/api-contract";
import { summarize, toolLabel, type TimelineItem } from "./activity";
import { random } from "./box-art";
import { STEP_LABEL } from "./steps";
import { isActive } from "./task-list";

/**
 * The marks sub-agents wear: small patterns of two tones. The outline alone tells them
 * apart, so they all share one colour.
 */
export const AGENT_SHAPES = [
  "clover",
  "lattice",
  "compass",
  "rings",
  "tiles",
  "bars",
  "halves",
  "burst",
  "petals",
  "hourglass",
  "crescent",
  "chevrons",
  "cross",
  "pyramid",
  "cube",
  "fan",
] as const;

export type AgentShapeName = (typeof AGENT_SHAPES)[number];

/** The one colour every sub-agent's mark is drawn in. Each theme sets its own. */
export const AGENT_COLOR = "text-agent";

/**
 * The shape of the sub-agent a chat started as its `ordinal`th. Each chat deals the shapes
 * in a random order of its own, drawn from its ID, so a sub-agent looks the same wherever
 * and whenever it is shown. None comes twice until all have been dealt.
 */
export function agentShape(chatId: string, ordinal: number): AgentShapeName {
  return shuffled(AGENT_SHAPES, chatId)[shapeIndex(ordinal)]!;
}

/** The items in an order that looks random and is always the same for the same seed. */
function shuffled<T>(items: readonly T[], seed: string): T[] {
  // FNV-1a, to make a number of the seed.
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index++)
    hash = Math.imul(hash ^ seed.charCodeAt(index), 0x01000193);
  const next = random(hash);
  const order = [...items];
  for (let last = order.length - 1; last > 0; last--) {
    const pick = Math.floor(next() * (last + 1));
    [order[last], order[pick]] = [order[pick]!, order[last]!];
  }
  return order;
}

function shapeIndex(ordinal: number): number {
  const count = AGENT_SHAPES.length;
  return Number.isFinite(ordinal) ? ((Math.trunc(ordinal) % count) + count) % count : 0;
}

/** How long a working sub-agent's mark takes to fade, in milliseconds, and again to come back. */
export const AGENT_FADE_MS = 1100;

/**
 * How far into its fade a mark starts, as an animation delay in milliseconds for a mark
 * drawn at `now`. Every mark keeps the one clock, so they fade in step whenever each
 * started.
 */
export function agentFadeDelay(now: number): number {
  const there = 2 * AGENT_FADE_MS;
  return Number.isFinite(now) ? 0 - (((Math.trunc(now) % there) + there) % there) : 0;
}

/** Names, in a main chat's address, the sub-agent shown beside it. */
export const AGENT_PARAM = "agent";

/**
 * Where a chat is read. A sub-agent's is read beside the chat that started it, so its
 * address is that chat's, naming it.
 */
export function chatPath(task: Pick<TaskDto, "id" | "agent">): string {
  return task.agent
    ? `/c/${task.agent.parentId}?${AGENT_PARAM}=${encodeURIComponent(task.id)}`
    : `/c/${task.id}`;
}

type Status = TaskDto["status"];

/** How a sub-agent's status reads where nothing more is known about it. */
export const AGENT_STATUS: Record<Status, string> = {
  queued: "Waiting to start",
  running: "Working",
  awaiting_input: "Waiting for an answer",
  completed: "Done",
  failed: "Failed",
  cancelled: "Stopped",
};

/** What a working chat is doing right now, from the latest activity its row carries. */
export function agentDoing(events: TaskDto["activity"]): string | undefined {
  if (!events?.length) return undefined;
  const { tool, step } = summarize(events);
  if (tool?.running)
    return toolLabel(
      [
        {
          kind: "tool",
          seq: 0,
          at: "",
          role: tool.role,
          name: tool.name,
          summary: tool.summary,
          result: undefined,
        },
      ],
      true,
    );
  // Between two tool calls it is only thinking, which "Working" already says.
  return step && /^(execution|draft|publication)\./.test(step) ? STEP_LABEL[step] : undefined;
}

/** The short line under a sub-agent's name: what it is doing, or how it ended. */
export function agentStatus(task: Pick<TaskDto, "status" | "mine" | "activity">): string {
  if (task.status === "running") return agentDoing(task.activity) ?? AGENT_STATUS.running;
  if (task.status === "awaiting_input" && task.mine) return "Needs your answer";
  return AGENT_STATUS[task.status];
}

/** The line under a chat that started sub-agents: how many, and how many are still at it. */
export function agentsSummary(agents: readonly Pick<TaskDto, "status">[]): string {
  const total = agents.length;
  const working = agents.filter(isActive).length;
  const all = `${total} sub-agent${total === 1 ? "" : "s"}`;
  if (!working) return all;
  return working === total ? `${all} working` : `${working} of ${all} working`;
}

/** How far along a sub-agent is, as the chat that started it says it. */
export type AgentStage = "starting" | "working" | "finished" | "failed" | "stopped" | "started";

/** `undefined`: nothing is known of it yet beyond that it was started. */
export function agentStage(status: Status | undefined): AgentStage {
  if (status === undefined) return "started";
  if (status === "completed") return "finished";
  if (status === "failed") return "failed";
  return status === "cancelled" ? "stopped" : "working";
}

/** Those that are through come first, then those still at it. */
const STAGES: readonly AgentStage[] = [
  "finished",
  "failed",
  "stopped",
  "working",
  "started",
  "starting",
];
const STAGE_WORDS: Record<AgentStage, string> = {
  finished: "finished",
  failed: "failed",
  stopped: "stopped",
  working: "started working",
  started: "started",
  starting: "starting",
};
const names = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/**
 * The sub-agents one reply started, in a single line: who is through and who is still at
 * it, as "Session map finished, Token audit and Login tests started working". Each part
 * says how its sub-agents are doing, so one that failed can be told apart.
 */
export function agentsLine(
  agents: readonly { name: string; stage: AgentStage }[],
): { stage: AgentStage; text: string }[] {
  return STAGES.flatMap((stage) => {
    const those = agents.filter((agent) => agent.stage === stage).map((agent) => agent.name);
    return those.length ? [{ stage, text: names.format(those) + " " + STAGE_WORDS[stage] }] : [];
  });
}

const TALLIED = [
  ["working", "working"],
  ["finished", "done"],
  ["failed", "failed"],
  ["stopped", "stopped"],
] as const;

/** A chat's sub-agents counted by how they are doing, as "2 working, 1 done". */
export function agentsTally(agents: readonly { status?: Status | undefined }[]): string {
  const stages = agents.map(({ status }) => agentStage(status ?? "running"));
  return TALLIED.flatMap(([stage, word]) => {
    const count = stages.filter((entry) => entry === stage).length;
    return count ? [count + " " + word] : [];
  }).join(", ");
}

/** When a sub-agent was last heard of in the chat that started it, and what it last reported. */
export interface AgentNews {
  at: string;
  report?: string | undefined;
}

/**
 * What a chat's events say of each sub-agent: when it was started or last reported, and
 * the report itself, which is all the chat keeps of a finished one's answer.
 */
export function agentNews(items: readonly TimelineItem[]): Map<string, AgentNews> {
  const news = new Map<string, AgentNews>();
  for (const item of items) {
    if (item.kind === "agents") {
      for (const { agent } of item.agents) if (agent) news.set(agent.taskId, { at: item.at });
    } else if (item.kind === "tool" && item.agent && item.result && !item.result.failed) {
      news.set(item.agent.taskId, { ...news.get(item.agent.taskId), at: item.at });
    } else if (item.kind === "agentMessage" && item.report) {
      news.set(item.from.taskId, { at: item.at, report: item.text });
    }
  }
  return news;
}

/** The start of what a sub-agent wrote, as one plain line. */
export function plainLine(markdown: string, length = 200): string {
  const text = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > length ? text.slice(0, length).trimEnd() + "…" : text;
}

/** A sub-agent as the chat that started it knows it, from its details or its own events. */
export interface KnownAgent extends AgentRef {
  /** Its chat's title, which the person can change. */
  title?: string | undefined;
  status?: Status | undefined;
  /** Put away: its chat can no longer be opened. */
  archived?: true | undefined;
}

/**
 * The sub-agents a chat started, oldest first. Its details name them with how each is
 * doing. Its events name the ones started since those details were read, and say how a
 * turn ended where the details do not.
 */
export function knownAgents(
  detail: TaskDetailDto["agents"],
  items: readonly TimelineItem[],
): KnownAgent[] {
  const known = new Map<string, KnownAgent>();
  const learn = (agent: KnownAgent) =>
    known.set(agent.taskId, { ...known.get(agent.taskId), ...agent });
  for (const item of items) {
    if (item.kind === "agents") {
      for (const { agent } of item.agents) if (agent) learn({ ...agent, status: "running" });
    } else if (item.kind === "tool" && item.agent && item.result && !item.result.failed) {
      // It was given more to do.
      learn({ ...item.agent, status: "running" });
    } else if (item.kind === "agentMessage") {
      const status = item.report?.outcome ?? known.get(item.from.taskId)?.status;
      learn({ ...item.from, status });
    }
  }
  // The details were read from the service, so they say more than the events can.
  for (const agent of detail ?? []) learn(agent);
  return [...known.values()].sort((a, b) => a.ordinal - b.ordinal);
}
