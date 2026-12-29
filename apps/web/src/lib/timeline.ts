/** A task's history: its events in, one item for each thing worth a row out. */
import {
  agentMessageSchema,
  agentRefSchema,
  toolDetailSchema,
  type ToolDetail,
  chatFileLimits,
  checklistDone,
  checklistSchema,
  conversationEventSchema,
  documentRefSchema,
  documentSourceSchema,
  draftEventSchema,
  executionPayloadSchema,
  memoryUpdateSchema,
  publicationEventSchema,
  skillDraftRefSchema,
  type AgentRef,
  type Checklist,
  type DocumentRef,
  type DocumentSource,
  type EventDto,
  type ExecutionCommand,
  type ExecutionPayload,
  type ExecutionResult,
  type FileCitation,
  type MemoryUpdate,
  type Plan,
  type PublicationEvent,
} from "@af/core/api-contract";
import { EFFORTS, type Effort } from "@af/core/domain";
import { taskTarget } from "@/lib/format";
import { olderEvents, type OlderItem } from "@/lib/older-events";
import { num, str, type Payload } from "@/lib/payload";

const effortOf = (value: unknown) => EFFORTS.find((effort) => effort === value);

export interface Base {
  seq: number;
  at: string;
}

export interface MessageFiles {
  taskId: string;
  seq: number;
  count: number;
}

/** A chat has one agent, the author. Tasks from before chats had a reviewer too. */
export type AgentRole = "author" | "reviewer";

/** A document as a save left it. `saved` tells apart the saves that fill in one version. */
export type WrittenDocument = DocumentRef & {
  saved: number;
  /** What the agent had read of the files it names. */
  sources?: DocumentSource[];
};

/** One sub-agent a chat asked for: on its way, started, or turned down. */
export interface SpawnedAgent {
  seq: number;
  /** As the agent named it when it asked. */
  name: string;
  /** The sub-agent it became, once the service has started it. */
  agent?: AgentRef;
  /** No sub-agent came of it, with the reason where one was given. */
  failed?: boolean;
  error?: string | undefined;
}

/** A command, or the edits a turn made, which run the same way. */
export type CommandItem = Base & {
  kind: "execution";
  id: string;
  messageId?: string;
  baseline?: boolean;
  edits?: { path: string; action: string }[];
  revision?: string;
  operation: ExecutionCommand;
  sha: string;
  headSha?: string;
  /** Whose draft and commit these are, in a chat with several repositories. Empty: of them all. */
  folder?: string;
  phase: ExecutionPayload["phase"];
  phaseAt?: string;
  draftStep?: "restoring" | "editing" | "capturing";
  progress?: Extract<ExecutionPayload, { phase: "setup" }>["progress"];
  startingServices?: ExecutionResult["services"];
  setupMs?: number;
  restoreMs?: number;
  output: string;
  result?: ExecutionResult;
};

export type ToolItem = Base & {
  kind: "tool";
  messageId?: string | undefined;
  role: AgentRole | undefined;
  name: string;
  summary: string;
  /** What it was given. Older calls only have the summary. */
  detail?: ToolDetail;
  /** Absent while the call is in flight. */
  result: { failed: boolean; output: string | undefined; error?: string } | undefined;
  /** The sub-agent a message was for. */
  agent?: AgentRef;
  /** The version of a document it saved. */
  document?: WrittenDocument;
  /** The skill it wrote, in older chats. */
  skillDraft?: string;
};

/** What one reply changed about what is remembered of the reader. IDs only: the texts are read apart. */
export type MemoryItem = Base & {
  kind: "memory";
  messageId?: string | undefined;
  /** Absent while the change is being made. */
  update?: MemoryUpdate;
};

/** The skills one reply took up by itself, by name. */
export type SkillItem = Base & {
  kind: "skill";
  messageId?: string | undefined;
  names: string[];
};

/** The steps of one turn as they stand, from the first time the agent listed them. */
export type ChecklistItem = Base & {
  kind: "checklist";
  messageId: string;
  checklist: Checklist;
  /** When its turn began. */
  since: string;
};

/** Sub-agents started one after another, kept in view as one line. */
export type AgentsItem = Base & {
  kind: "agents";
  messageId?: string | undefined;
  agents: SpawnedAgent[];
};

/** What a sub-agent sent back: its report when a turn ended, a question or a note. */
type AgentMessageItem = Base & {
  kind: "agentMessage";
  from: { taskId: string; name: string; ordinal: number };
  text: string;
  report?: { outcome: "completed" | "failed" | "cancelled"; turn: number } | undefined;
  /** It passed this on and needs no answer. */
  note?: true | undefined;
};

/** What an older answer proposed, by ID. Since 2026-12-26 the text is a part of the answer. */
type OlderProposalIds = { taskId: string; ids: string[] };

/** Something the agent said. */
export type MessageItem = Base & {
  kind: "message";
  role: AgentRole | undefined;
  text: string;
  /** Said in a chat, unlike the updates of older tasks. */
  conversation?: boolean;
  completion?: Base & {
    id: string;
    totalMs?: number | undefined;
    citations: FileCitation[];
    pluginActions?: OlderProposalIds;
    /** The skill an older turn wrote. */
    skillDraft?: { taskId: string; id: string };
    /** What it proposes to do, from a turn in plan mode. */
    plan?: Plan & { turn: number };
    /** What it said while working, before the answer. */
    narration?: string;
  };
  /** While it streams: where the text after its latest tool call or command starts. */
  answer?: { id: string; from: number; at: string };
  /** A sentence the agent wrote before a group of tool calls, with the reply it belongs to. */
  note?: string;
  /** An older task's summary of its work, and one that repeats what was just said. */
  submitted?: boolean;
  submission?: string;
};

export type UserItem = Base & {
  kind: "user";
  text: string;
  steer: boolean;
  automatic: boolean;
  /** Written by the agent of the chat that started this sub-agent, not by the person. */
  fromParent?: boolean;
  sideChatId?: string;
  files?: MessageFiles;
  /** It went ahead with a plan: the event that holds it. */
  approvesPlan?: number;
  modelChange?: { from: string; to: string };
  effortChange?: { from: Effort; to: Effort };
};

export type PublicationItem = Base & {
  kind: "publication";
  receipt: PublicationEvent;
  startedAt: string;
};

export type TimelineItem =
  | UserItem
  | MessageItem
  | ToolItem
  | CommandItem
  | ChecklistItem
  | AgentsItem
  | AgentMessageItem
  | MemoryItem
  | SkillItem
  | PublicationItem
  | OlderItem
  | (Base &
      (
        | { kind: "repo"; target: string; reason: string | undefined }
        | { kind: "branchSwitch"; repository: string; from: string | null; to: string }
        | { kind: "log"; text: string; timing?: boolean }
        | {
            kind: "outcome";
            outcome: "completed" | "failed" | "cancelled";
            text: string | undefined;
          }
      ));

const baseOf = ({ seq, createdAt }: EventDto): Base => ({ seq, at: createdAt });

function roleOf(p: Payload): AgentRole | undefined {
  const role = str(p, "role", "agent");
  return role === "author" || role === "reviewer" ? role : undefined;
}

export function messageFiles(event?: EventDto): MessageFiles | undefined {
  const count = event && num(event.payload, "fileCount");
  if (event && count && Number.isInteger(count) && count > 0 && count <= chatFileLimits.count)
    return { taskId: event.taskId, seq: event.seq, count };
  return undefined;
}

/** Events that are not known, such as those of a newer server, have nothing to show. */
export function buildTimeline(events: readonly EventDto[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  const replies = replyEvents(items);
  const worked: Worked = (messageId, at) => replies.worked(messageId, at);
  const tools = toolEvents(items, worked);
  const commands = commandEvents(items, worked);
  const checklists = checklistEvents(items, worked, events[0]?.createdAt);
  const older = olderEvents(items);
  for (const event of events) {
    const { payload: p } = event;
    switch (event.type) {
      case "user.message": {
        const item = sentMessage(event);
        if (item) items.push(item);
        if (p.steer !== true) checklists.turnStarted(event);
        break;
      }
      case "agent.message":
        replies.said(event);
        break;
      case "agent.tool":
        tools.called(event);
        break;
      case "agent.checklist":
        checklists.listed(event);
        break;
      case "draft":
        commands.drafted(event);
        break;
      case "execution":
        commands.ran(event);
        break;
      case "publication":
        published(items, event);
        break;
      case "task.status":
        if (p.status === "queued") tools.stopped();
        replies.restarted(event);
        break;
      case "step.started":
        tools.stopped();
        older.add(event);
        break;
      case "repo.resolved":
        // The agent's own choice, partway through a turn, is said by the call that made it.
        if (!p.messageId)
          items.push({
            ...baseOf(event),
            kind: "repo",
            target:
              taskTarget({
                tla: str(p, "tla", "tlaKey") ?? null,
                repo: str(p, "repo", "repoName") ?? null,
                repoSlug: str(p, "slug", "repoSlug") ?? null,
              }) ?? "repository",
            reason: str(p, "reason"),
          });
        break;
      case "branch.switched":
        switched(items, event);
        break;
      case "task.log": {
        if (["sandbox.stats", "changes", "agent.context"].includes(String(p.kind))) break;
        const text = str(p, "message", "text");
        const timing = p.kind === "agent.timing" || p.kind === "task.timing";
        if (text) items.push({ ...baseOf(event), kind: "log", text, ...(timing && { timing }) });
        break;
      }
      case "task.completed":
        if (!replies.completed(event)) older.completed(event);
        break;
      case "task.failed":
        items.push({
          ...baseOf(event),
          kind: "outcome",
          outcome: "failed",
          text: str(p, "error", "message", "reason"),
        });
        break;
      case "task.cancelled":
        older.cancelled();
        items.push({
          ...baseOf(event),
          kind: "outcome",
          outcome: "cancelled",
          text: str(p, "reason", "message"),
        });
        break;
      default:
        older.add(event);
        break;
    }
  }
  return items;
}

/** What the person sent, or another agent did in their place. */
function sentMessage(event: EventDto): UserItem | AgentMessageItem | undefined {
  const { payload: p } = event;
  const sent = agentMessageSchema.safeParse(p).data;
  if (sent?.from.kind === "agent") {
    // A sub-agent wrote this, so it does not read as the person's own message.
    const { taskId, name, ordinal } = sent.from;
    return {
      ...baseOf(event),
      kind: "agentMessage",
      from: { taskId, name, ordinal },
      text: sent.text,
      report: sent.report,
      ...(sent.note && { note: sent.note }),
    };
  }
  const files = messageFiles(event);
  // Files can come without words.
  const text = str(p, "text", "message") ?? (files && "");
  const from = str(p, "previousModel");
  const to = str(p, "model");
  const effort = { from: effortOf(p.previousEffort), to: effortOf(p.effort) };
  return text === undefined
    ? undefined
    : {
        ...baseOf(event),
        kind: "user",
        text,
        steer: p.steer === true,
        automatic: p.source === "automatic",
        files,
        ...(typeof p.sideChatId === "string" && { sideChatId: p.sideChatId }),
        ...(typeof p.approvesPlan === "number" && { approvesPlan: p.approvesPlan }),
        ...(from && to && from !== to && { modelChange: { from, to } }),
        ...(effort.from &&
          effort.to &&
          effort.from !== effort.to && { effortChange: { from: effort.from, to: effort.to } }),
        ...(sent?.from.kind === "parent" && { fromParent: true }),
      };
}

/** Until the next message, only where each repository started and ended up counts. */
function switched(items: TimelineItem[], event: EventDto) {
  const { data } = conversationEventSchema.safeParse(event);
  if (data?.type !== "branch.switched") return;
  let { from } = data.payload;
  const { repository, to } = data.payload;
  for (let i = items.length - 1; items[i]?.kind === "branchSwitch"; i--) {
    const earlier = items[i] as Extract<TimelineItem, { kind: "branchSwitch" }>;
    if (earlier.repository !== repository) continue;
    from = earlier.from;
    items.splice(i, 1);
    break;
  }
  if (from !== to) items.push({ ...baseOf(event), kind: "branchSwitch", repository, from, to });
}

/** The steps of one publication are one item, which says how far it is. */
function published(items: TimelineItem[], event: EventDto) {
  const receipt = publicationEventSchema.safeParse(event.payload).data;
  if (!receipt) return;
  const at = event.createdAt;
  const known = items.findLast(
    (one): one is PublicationItem => one.kind === "publication" && one.receipt.id === receipt.id,
  );
  // One that is part of an answer can have messages and work after its first step.
  if (known && (receipt.answer || known === items.at(-1))) Object.assign(known, { receipt, at });
  else items.push({ ...baseOf(event), kind: "publication", receipt, startedAt: at });
}

/** The agent's replies. One streams in pieces, then its turn completes with the whole of it. */
function replyEvents(items: TimelineItem[]) {
  let open: { id: string; item: MessageItem } | undefined;
  /** The replies that did some work. */
  const working = new Set<string>();
  const message = (event: EventDto, text: string): MessageItem => ({
    ...baseOf(event),
    kind: "message",
    role: "author",
    conversation: true,
    text,
  });
  return {
    /** Any text after this work could be the answer. */
    worked(id: string | undefined, at: string) {
      if (!id) return;
      working.add(id);
      if (open?.id === id) open.item.answer = { id, from: open.item.text.length, at };
    },
    /** A fresh lease restarts this same answer. Retire only its abandoned prefix. */
    restarted({ payload }: EventDto) {
      if (!open || payload.messageId !== open.id) return;
      items.splice(items.indexOf(open.item), 1);
      open = undefined;
    },
    said(event: EventDto) {
      const { payload: p, createdAt: at } = event;
      const id = str(p, "messageId");
      if (!id || typeof p.text !== "string") {
        // An update from an older task.
        const text = str(p, "text", "message", "content");
        if (text) items.push({ ...baseOf(event), kind: "message", role: roleOf(p), text });
      } else if (p.note === true) {
        // The sentence streamed as if it were the answer. It stays where it was said,
        // and a fresh lease no longer takes it away.
        working.add(id);
        if (open?.id !== id) items.push({ ...message(event, p.text), note: id });
        else {
          Object.assign(open.item, { text: p.text, note: id });
          delete open.item.answer;
          open = undefined;
        }
      } else if (open?.id === id) {
        const { item } = open;
        if (item.answer?.from === item.text.length) item.answer.at = at;
        item.text += p.text;
      } else {
        const answer = working.has(id) && { answer: { id, from: 0, at } };
        open = { id, item: { ...message(event, p.text), ...answer } };
        items.push(open.item);
      }
    },
    /** Says whether a reply is what completed. Older tasks end with an outcome instead. */
    completed(event: EventDto): boolean {
      const { payload: p, taskId } = event;
      const parsed = conversationEventSchema.safeParse(event).data;
      const payload = parsed?.type === "task.completed" ? parsed.payload : undefined;
      // Cross-repository reads can hold the entire answer until access is rechecked.
      // In that case the completion is the first and only message for this turn.
      if (payload && open?.id !== payload.messageId) {
        open = { id: payload.messageId, item: message(event, payload.summary) };
        items.push(open.item);
      }
      if (!open || p.messageId !== open.id) return false;
      const { id, item } = open;
      const narration = item.text.slice(0, item.answer?.from ?? 0).trim();
      // A turn has one draft, however often the agent rewrote it.
      const skillDraft = items.findLast(
        (one): one is ToolItem => one.kind === "tool" && one.messageId === id && !!one.skillDraft,
      )?.skillDraft;
      const ids = payload?.pluginActionIds;
      delete item.answer;
      item.text = str(p, "summary", "message", "reason") ?? item.text;
      item.completion = {
        ...baseOf(event),
        id,
        totalMs: payload?.timing?.totalMs,
        citations: payload?.citations ?? [],
        ...(narration && { narration }),
        ...(ids?.length && { pluginActions: { taskId, ids } }),
        ...(skillDraft && { skillDraft: { taskId, id: skillDraft } }),
        ...(payload?.plan && { plan: { ...payload.plan, turn: payload.turn } }),
      };
      open = undefined;
      return true;
    },
  };
}

type Worked = (messageId: string | undefined, at: string) => void;

/** The agent's tool calls, each from when it starts until it has a result. */
function toolEvents(items: TimelineItem[], worked: Worked) {
  // Some historical tool events have a step number to distinguish concurrent calls.
  type Call = string | number | undefined;
  const open = new Map<ToolItem, Call>();
  const spawns = new Map<Call, SpawnedAgent>();
  const memories = new Map<Call, MemoryItem>();

  const written = ({ seq, payload }: EventDto): WrittenDocument | undefined => {
    const document = documentRefSchema.safeParse(payload.document).data;
    const sources = documentSourceSchema.array().safeParse(payload.sources).data;
    return document && { ...document, saved: seq, ...(sources && { sources }) };
  };

  /** Never folded away with the other calls: these are chats to go and look at. */
  function spawn(event: EventDto, call: Call, finished: boolean) {
    const { payload: p } = event;
    if (!finished) {
      const messageId = str(p, "messageId");
      const name = str(p, "summary")?.replace(/^Start sub-agent /, "") ?? "Sub-agent";
      const spawned: SpawnedAgent = { seq: event.seq, name };
      spawns.set(call, spawned);
      const last = items.at(-1);
      if (last?.kind === "agents" && last.messageId === messageId) last.agents.push(spawned);
      else items.push({ ...baseOf(event), kind: "agents", messageId, agents: [spawned] });
      return;
    }
    const spawned = spawns.get(call);
    if (!spawned) return;
    spawns.delete(call);
    const agent = p.isError === true ? undefined : agentRefSchema.safeParse(p.agent).data;
    if (agent) spawned.agent = agent;
    else Object.assign(spawned, { failed: true, error: str(p, "error") });
  }

  /** Always in view, like sub-agents: people should notice what is remembered of them. */
  function remember(event: EventDto, call: Call, finished: boolean) {
    const { payload: p } = event;
    if (!finished) {
      const item: MemoryItem = {
        ...baseOf(event),
        kind: "memory",
        messageId: str(p, "messageId"),
      };
      memories.set(call, item);
      items.push(item);
      return;
    }
    const item = memories.get(call);
    if (!item) return;
    memories.delete(call);
    const update = p.isError === true ? null : memoryUpdateSchema.safeParse(p.memory).data;
    // Nothing was changed. If they asked for it, the answer says why.
    if (update) item.update = update;
    else items.splice(items.indexOf(item), 1);
  }

  function finish(event: EventDto, tool: ToolItem) {
    const { payload: p } = event;
    const exitCode = num(p, "exitCode");
    const failed = p.isError === true || p.timedOut === true || !!exitCode;
    const error = failed ? str(p, "error") : undefined;
    tool.result = { failed, output: str(p, "output", "outputTail"), ...(error && { error }) };
    const agent = agentRefSchema.safeParse(p.agent).data;
    if (agent) tool.agent = agent;
    if (failed) return;
    const document = written(event);
    if (document) tool.document = document;
    const draft = skillDraftRefSchema.safeParse(p.skillDraft).data;
    if (draft) tool.skillDraft = draft.id;
  }

  return {
    /** The agent starts over or is gone, so what was open will never finish. */
    stopped() {
      open.clear();
      spawns.clear();
    },
    called(event: EventDto) {
      const { payload: p } = event;
      const name = str(p, "tool", "name") ?? "tool";
      const call = str(p, "toolCallId") ?? num(p, "stepIndex");
      const finished = p.phase === "finished";
      const messageId = str(p, "messageId");
      if (!finished) worked(messageId, event.createdAt);
      if (name === "spawn_agent") return spawn(event, call, finished);
      if (name === "update_memory") return remember(event, call, finished);
      if (name === "use_skill") {
        const used = str(p, "summary");
        if (finished && used && p.isError !== true)
          items.push({ ...baseOf(event), kind: "skill", messageId, names: [used] });
        return;
      }
      const role = roleOf(p);
      if (finished) {
        const [tool] =
          [...open].find(([one, id]) => one.role === role && one.name === name && id === call) ??
          [];
        if (!tool) return;
        open.delete(tool);
        finish(event, tool);
        return;
      }
      const summary = str(p, "summary", "command", "path") ?? "";
      // A new document opens as soon as it has a title, while the rest is being written.
      const document = written(event);
      const detail = toolDetailSchema.safeParse(p.detail).data;
      const tool: ToolItem = {
        ...baseOf(event),
        kind: "tool",
        messageId,
        role,
        name,
        summary,
        result: undefined,
        ...(detail && { detail }),
        ...(document && { document }),
      };
      open.set(tool, call);
      items.push(tool);
    },
  };
}

/** The steps the agent sets out to take. Each event holds the whole list of its turn. */
function checklistEvents(items: TimelineItem[], worked: Worked, start: string | undefined) {
  let since = start;
  const lists = new Map<string, ChecklistItem>();
  return {
    turnStarted: ({ createdAt }: EventDto) => (since = createdAt),
    listed(event: EventDto) {
      const checklist = checklistSchema.safeParse(event.payload).data;
      const messageId = str(event.payload, "messageId");
      if (!checklist || !messageId) return;
      // The last step is checked off with the answer, so that ends nothing the agent says.
      if (!checklistDone(checklist)) worked(messageId, event.createdAt);
      const known = lists.get(messageId);
      if (known) {
        known.checklist = checklist;
        return;
      }
      const base = baseOf(event);
      const item: ChecklistItem = {
        ...base,
        kind: "checklist",
        messageId,
        checklist,
        since: since ?? base.at,
      };
      lists.set(messageId, item);
      items.push(item);
    },
  };
}

/** The commands the agent ran, and its edits, which run the same way. */
function commandEvents(items: TimelineItem[], worked: Worked) {
  const edits = new Map<string, CommandItem["edits"]>();
  const commands = new Map<string, CommandItem>();
  return {
    drafted(event: EventDto) {
      const data = draftEventSchema.safeParse(event.payload).data;
      if (!data?.executionId) return;
      const { executionId, files, phase } = data;
      if (files) edits.set(executionId, files);
      const item = commands.get(executionId);
      if (!item || item.result) return;
      if (phase === "restoring" || phase === "editing" || phase === "capturing") {
        item.draftStep = phase;
        item.phaseAt = event.createdAt;
      }
    },
    ran(event: EventDto) {
      const data = executionPayloadSchema.safeParse(event.payload).data;
      if (!data) return;
      if (data.phase === "requested") {
        worked(data.messageId, event.createdAt);
        const item: CommandItem = {
          ...baseOf(event),
          kind: "execution",
          id: data.executionId,
          messageId: data.messageId,
          operation: data.operation,
          edits: edits.get(data.executionId),
          baseline: data.baseline,
          revision: data.draftRevision,
          sha: data.revision.sha,
          headSha: data.headSha,
          folder: data.folder,
          phase: data.phase,
          output: "",
        };
        commands.set(item.id, item);
        items.push(item);
        return;
      }
      const item = commands.get(data.executionId);
      if (!item || item.result) return;
      if (data.phase === "output") {
        item.output += data.text;
        return;
      }
      item.phase = data.phase;
      item.startingServices = data.phase === "services" ? data.services : undefined;
      if ("result" in data) {
        item.result = data.result;
        return;
      }
      item.phaseAt = event.createdAt;
      item.draftStep = undefined;
      item.progress = data.phase === "setup" ? data.progress : undefined;
      if (data.phase === "copying") {
        item.setupMs = data.setupMs;
        item.restoreMs = data.restoreMs;
      }
    },
  };
}
