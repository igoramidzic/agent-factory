/** How a task's history reads: work that is over folds, and what matters stays in view. */
import type { FileCitation } from "@af/core/api-contract";
import type { CheckResult } from "@/lib/older-events";
import { publicationRequests } from "@/lib/publication-prompts";
import { SETUP_STEPS } from "@/lib/steps";
import type {
  AgentsItem,
  Base,
  ChecklistItem,
  CommandItem,
  MemoryItem,
  MessageItem,
  PublicationItem,
  SkillItem,
  TimelineItem,
  ToolItem,
  WrittenDocument,
} from "@/lib/timeline";

type SetupItem = Extract<TimelineItem, { kind: "step" | "repo" | "log" }>;

export type ThreadEntry =
  /** A tool call is always part of a run. */
  | Exclude<TimelineItem, { kind: "tool" }>
  | (Base &
      (
        | {
            kind: "chatWork";
            tools: ToolItem[];
            commands: CommandItem[];
            seconds: number;
            citations: FileCitation[];
            narration?: string | undefined;
            checklist?: ChecklistItem | undefined;
            /** The same work as it was listed before it folded. */
            rows: ThreadEntry[];
          }
        | { kind: "work"; items: ThreadEntry[]; durationMs: number }
        | { kind: "setup"; items: SetupItem[] }
        | {
            kind: "tools";
            tools: ToolItem[];
            /** Commands and edits of the same run, and everything in the order it happened. */
            commands?: CommandItem[];
            rows?: (ToolItem | CommandItem)[];
          }
        | { kind: "agent" }
        /** What a turn wrote for the reader, each at the version the turn left it at. */
        | { kind: "documents"; documents: WrittenDocument[] }
        | { kind: "verification"; checks: CheckResult[] }
      ));

export type ToolRunEntry = Extract<ThreadEntry, { kind: "tools" }>;

/** Keep brief updates intact. A report usually opens with the result, then lists details. */
export function updatePreview(text: string): string | undefined {
  const body = text.trim();
  if (body.length <= 320 && body.split("\n").length <= 5) return;
  const lead = body.split(/\n\s*\n|\n(?=\s*(?:[-*+] |\d+\. ))/, 1)[0]!;
  if (lead.length <= 240) return lead;
  const sentence = lead.match(/^.{1,239}[.!?](?=\s)/su);
  return sentence?.[0] ?? lead;
}

/**
 * Agents sometimes say a line between tool calls. Text after a tool call is taken for the
 * answer once it is longer than this, or once the turn completes.
 */
const NARRATION_MAX = 160;
/** The same while steps of its checklist are open. What it says then is rarely the answer yet. */
const NARRATION_MAX_WORKING = 600;

/** The reply a message is, once it may be one. */
const replyId = ({ completion, answer }: MessageItem) => completion?.id ?? answer?.id;

/** What a turn begins after: the end of the one before it, or the message that asks for it. */
export const beginsTurn = (item: TimelineItem | ThreadEntry) =>
  item.kind === "outcome" || (item.kind === "user" && !item.steer);

/** One more tool call or command for the run that `last` sums up, or the start of a new run. */
function gather(last: ThreadEntry | undefined, item: ToolItem | CommandItem) {
  const run = last?.kind === "tools" ? last : undefined;
  const first = run?.tools[0] ?? run?.commands?.[0];
  if (
    !run ||
    first?.messageId !== item.messageId ||
    (item.kind === "tool" && run.tools[0] && run.tools[0].role !== item.role)
  )
    return start(item);
  if (item.kind === "tool") {
    run.tools.push(item);
    run.rows?.push(item);
  } else {
    run.rows ??= [...run.tools];
    run.rows.push(item);
    (run.commands ??= []).push(item);
  }
  return undefined;
}
function start(item: ToolItem | CommandItem): ThreadEntry {
  const base = { kind: "tools" as const, seq: item.seq, at: item.at };
  return item.kind === "tool"
    ? { ...base, tools: [item] }
    : { ...base, tools: [], commands: [item], rows: [item] };
}

/** What a reply that is over did for it. */
interface Reply {
  tools: ToolItem[];
  commands: CommandItem[];
  checklist?: ChecklistItem;
  /** The sub-agents it started, wherever in the reply it did. */
  agents: AgentsItem[];
  /** One of them wrote back before the reply was given. */
  heardBack: boolean;
  /** What it pushed on the way. */
  pushes: PublicationItem[];
}

/**
 * The replies that are over, by ID. A streamed message can start before its last tool calls, so
 * their work is gathered here, and the log itself keeps the order things happened in.
 */
function finishedReplies(items: readonly TimelineItem[]): ReadonlyMap<string, Reply> {
  const replies = new Map<string, Reply>();
  // The last step ends with the answer, so that one alone says nothing.
  const working = new Set(
    items.flatMap((item) =>
      item.kind === "checklist" && item.checklist.steps.length - item.checklist.done > 1
        ? [item.messageId]
        : [],
    ),
  );
  for (const item of items) {
    if (item.kind !== "message") continue;
    const { completion, answer, text } = item;
    const most = answer && working.has(answer.id) ? NARRATION_MAX_WORKING : NARRATION_MAX;
    // The work is over when the answer starts, a few seconds before the turn completes.
    const id =
      completion?.id ??
      (answer && text.slice(answer.from).trim().length > most ? answer.id : undefined);
    if (id) replies.set(id, { tools: [], commands: [], agents: [], heardBack: false, pushes: [] });
  }
  const given = new Set<Reply>();
  /** By the sub-agent it started. */
  const startedBy = new Map<string, Reply>();
  for (const item of items) {
    if (item.kind === "message") {
      const reply = replies.get(replyId(item) ?? "");
      if (reply) given.add(reply);
    } else if (item.kind === "checklist") {
      const reply = replies.get(item.messageId);
      if (reply) reply.checklist = item;
    } else if (item.kind === "publication") {
      replies.get(item.receipt.answer ?? "")?.pushes.push(item);
    } else if (item.kind === "agentMessage") {
      const reply = startedBy.get(item.from.taskId);
      if (reply && !given.has(reply)) reply.heardBack = true;
    } else if (item.kind === "tool" || item.kind === "execution" || item.kind === "agents") {
      const reply = replies.get(item.messageId ?? "");
      if (!reply) continue;
      if (item.kind === "tool") reply.tools.push(item);
      else if (item.kind === "execution") reply.commands.push(item);
      else {
        reply.agents.push(item);
        for (const { agent } of item.agents) if (agent) startedBy.set(agent.taskId, reply);
      }
    }
  }
  return replies;
}

/** A turn's work, listed the way it was while the agent was still at it. */
function workRows(items: readonly TimelineItem[], id: string, narration?: string) {
  const rows: ThreadEntry[] = [];
  for (const item of items) {
    if (item.kind === "message") {
      if (item.note === id) rows.push(item);
      else if (narration && replyId(item) === id)
        rows.push({
          kind: "message",
          role: "author",
          conversation: true,
          seq: item.seq,
          at: item.at,
          text: narration,
        });
    } else if ((item.kind === "execution" || item.kind === "tool") && item.messageId === id) {
      const run = gather(rows.at(-1), item);
      if (run) rows.push(run);
    }
  }
  return rows;
}

/** What a reply shows, once it is over: its work in one line, and what it said. */
function* repliedWith(items: readonly TimelineItem[], item: MessageItem, id: string, reply: Reply) {
  const { tools, commands, checklist } = reply;
  const { completion, answer } = item;
  const { seq, at } = completion ?? { seq: item.seq, at: answer!.at };
  const citations = completion?.citations ?? [];
  const narration = completion
    ? completion.narration
    : item.text.slice(0, answer!.from).trim() || undefined;
  if (
    tools.length ||
    commands.length ||
    citations.length ||
    checklist ||
    // With nothing but sub-agents started, what it said first still belongs to the work.
    (narration && reply.agents.length)
  ) {
    const began = [tools[0], commands[0], checklist].flatMap((first) =>
      first ? [Date.parse(first.at)] : [],
    );
    const elapsed =
      completion?.totalMs ??
      Date.parse(at) - (began.length ? Math.min(...began) : Date.parse(item.at));
    yield {
      kind: "chatWork",
      seq,
      at,
      tools,
      commands,
      citations,
      narration,
      checklist,
      rows: workRows(items, id, narration),
      seconds: Math.max(1, Math.round(elapsed / 1000)),
    } satisfies ThreadEntry;
  }
  // The sub-agents it started stay in view, between its work and what it said, unless they
  // are already above something one of them sent.
  const [first] = reply.heardBack ? [] : reply.agents;
  if (first) yield { ...first, agents: reply.agents.flatMap((card) => card.agents) };
  yield completion ? item : { ...item, text: item.text.slice(answer!.from).trimStart() };
  yield* reply.pushes;
}

const SAID = [
  "outcome",
  "user",
  "agentMessage",
  "answer",
  "question",
  "pr",
  "branch",
  "branchSwitch",
] as const;
type Said = Extract<TimelineItem, { kind: "message" | (typeof SAID)[number] }>;

/** What ends the work before it, in a turn that is over. */
const isSaid = (item: TimelineItem): item is Said =>
  item.kind === "message" ? !!item.conversation : SAID.some((kind) => kind === item.kind);

/** The steps of an older task in which an agent worked. */
const AGENT_STEPS: ReadonlySet<string> = new Set(["implement", "review"]);

/** The rows in the order things happened, with the work that is over folded. */
function listRows(
  items: readonly TimelineItem[],
  replies: ReadonlyMap<string, Reply>,
  lastOutcome: number,
  live: boolean,
) {
  const entries: ThreadEntry[] = [];
  const lastTurnEnd = items.findLastIndex(
    (item) =>
      ["outcome", "question", "answer"].includes(item.kind) ||
      (item.kind === "user" && !item.steer),
  );
  /** Where what the agent is at begins, while it is at something. */
  let agentStart: number | undefined;
  /** Where the work since the last thing said begins. */
  let workStart = 0;
  /** What follows is new work. */
  const settle = () => {
    workStart = entries.length;
    agentStart = undefined;
  };
  /** Sums up everything since the last thing said as one line of finished work. */
  function closeWork(end: string) {
    const first = entries[workStart];
    if (!first) return;
    entries.push({
      kind: "work",
      seq: first.seq,
      at: first.at,
      durationMs: Date.parse(end) - Date.parse(first.at),
      items: entries.splice(workStart),
    });
  }

  // Older publication turns included a model-written preview before publication
  // started. Keep the tool calls, but let the actual receipt answer the request.
  function dropPreview(item: PublicationItem) {
    const reply = entries.at(-1);
    const work = entries.at(-2);
    const request = entries.at(work?.kind === "chatWork" ? -3 : -2);
    if (
      reply?.kind !== "message" ||
      !reply.completion ||
      request?.kind !== "user" ||
      !publicationRequests.has(request.text)
    )
      return;
    entries.pop();
    const waited = Math.round((Date.parse(item.at) - Date.parse(item.startedAt)) / 1000);
    if (work?.kind === "chatWork") work.seconds += Math.max(0, waited);
  }

  // The sub-agents a chat started stay in view. The work before them folds as it would
  // at anything else said, and the agent is still at work after them.
  function listAgents(item: AgentsItem, over: boolean) {
    const last = entries.at(-1);
    // Started in the same breath, they are one line.
    const joined = last?.kind === "agents" && last.messageId === item.messageId;
    if (!over) agentStart ??= entries.length;
    if (joined) entries[entries.length - 1] = { ...last, agents: [...last.agents, ...item.agents] };
    else {
      if (over) closeWork(item.at);
      entries.push(item);
    }
    if (over) settle();
  }

  /** Anything else is a row of its own, or one more of what the last row sums up. */
  function addRow(
    item: Exclude<
      TimelineItem,
      { kind: "agents" | "publication" | "memory" | "skill" | "checklist" }
    >,
  ) {
    const last = entries.at(-1);
    const base = { seq: item.seq, at: item.at };
    if (item.kind === "log" && item.timing) {
      agentStart = undefined;
      return;
    }
    if (
      item.kind === "repo" ||
      (item.kind === "step" && SETUP_STEPS.has(item.step)) ||
      (last?.kind === "setup" && item.kind === "log")
    ) {
      agentStart = undefined;
      if (last?.kind === "setup") last.items.push(item);
      else entries.push({ ...base, kind: "setup", items: [item] });
      return;
    }
    // The author's closing report and the submitted summary often describe the same pass.
    // Keep the report's key so the arriving summary doesn't close an open disclosure.
    if (
      item.kind === "message" &&
      item.submitted &&
      last?.kind === "message" &&
      last.role === "author" &&
      !last.submitted
    ) {
      const duplicate = item.text.trim() === last.text.trim();
      if (duplicate || updatePreview(last.text)) {
        entries[entries.length - 1] = {
          ...last,
          submitted: true,
          ...(!duplicate && { submission: item.text }),
        };
        agentStart = undefined;
        return;
      }
    }
    if (item.kind === "step") {
      const working = AGENT_STEPS.has(item.step);
      agentStart = working ? entries.length : undefined;
      if (working) entries.push({ ...base, kind: "agent" });
      else if (item.step === "verify") entries.push({ ...base, kind: "verification", checks: [] });
      else entries.push(item);
    } else if (item.kind === "tool" || (item.kind === "execution" && item.messageId)) {
      // A chat's reads, edits and commands between two things it said are one line.
      agentStart ??= entries.length;
      const run = gather(last, item);
      if (run) entries.push(run);
    } else if (item.kind === "checks" && last?.kind === "verification") {
      last.checks.push(...item.checks);
    } else {
      if (item.kind === "message" && !item.submitted) agentStart ??= entries.length;
      else if (
        // Guidance, and word from a sub-agent, reach an agent at work without stopping it.
        (item.kind === "agentMessage" || (item.kind === "user" && item.steer)) &&
        agentStart !== undefined
      )
        agentStart = entries.length;
      else if (item.kind !== "log") agentStart = undefined;
      entries.push(item);
      // The agent is at it from here, though it may take a while to have anything to show.
      if (live && item.kind === "user" && !item.steer) agentStart = entries.length;
    }
  }

  for (const [index, item] of items.entries()) {
    const over = index <= lastOutcome;
    const reply = "messageId" in item && item.messageId ? replies.get(item.messageId) : undefined;
    // Placed once the rest is in order. Until then it only says that the agent is at work.
    if (item.kind === "memory" || item.kind === "skill" || item.kind === "checklist") {
      if (!over) agentStart ??= entries.length;
      continue;
    }
    // A finished reply lists its own work and the sub-agents it started. Not once one of those
    // wrote back before the answer: the line that introduces a sub-agent stays above what it
    // sent, where it was started.
    if (reply && !(item.kind === "agents" && reply.heardBack)) continue;
    if (item.kind === "agents") {
      listAgents(item, over);
      continue;
    }
    if (item.kind === "publication") {
      const { answer } = item.receipt;
      // Its link belongs under the answer. Until then the push is one step of the work.
      if (answer && replies.has(answer)) continue;
      if (answer && live && index > lastTurnEnd) {
        agentStart ??= entries.length;
        continue;
      }
      dropPreview(item);
      entries.push(item);
      settle();
      continue;
    }
    if (item.kind === "message") {
      // What it said along the way is listed with the work, under the line that sums it up.
      if (item.note && replies.has(item.note)) continue;
      const id = replyId(item);
      const finished = id && replies.get(id);
      if (finished) {
        entries.push(...repliedWith(items, item, id, finished));
        settle();
        continue;
      }
    }
    if (over && isSaid(item)) {
      closeWork(item.kind === "answer" ? (item.requestedAt ?? item.at) : item.at);
      // A turn that broke off or was stopped still shows how far it came.
      const left = item.kind === "outcome" && openChecklist(items.slice(0, index), replies);
      if (left) entries.push(left);
      entries.push(item);
      settle();
      continue;
    }
    if (item.kind === "message" && item.answer && live && index > lastTurnEnd) {
      agentStart ??= entries.length;
      const text = item.text.slice(0, item.answer.from);
      if (text.trim()) entries.push({ ...item, text });
      continue;
    }
    addRow(item);
  }
  return { entries, agentStart };
}

/**
 * Folds routine activity.
 * While `live`, text that may yet prove to be the answer is held back until that is known.
 */
export function threadEntries(items: readonly TimelineItem[], live = false) {
  const replies = finishedReplies(items);
  // A follow-up can be live while earlier turns are already finished.
  const lastOutcome = items.findLastIndex((item) => item.kind === "outcome");
  const { entries, agentStart } = listRows(items, replies, lastOutcome, live);
  const thinking =
    items.length === 0 ||
    (agentStart !== undefined &&
      !entries
        .slice(agentStart)
        .some((entry) =>
          entry.kind === "agents"
            ? entry.agents.some((spawned) => !spawned.agent && !spawned.failed)
            : entry.kind === "tools" &&
              [...entry.tools, ...(entry.commands ?? [])].some((work) => !work.result),
        ));

  let liveFrom = agentStart ?? items.length;
  /** Puts something among the rows, before what the agent is at if it is `settled`. */
  const insert = (index: number, entry: ThreadEntry, settled = index < liveFrom) => {
    entries.splice(index, 0, entry);
    if (settled) liveFrom++;
  };
  /** Where a reply says something, or where it will: after whatever came before. */
  const placeOf = ({ messageId = "", seq }: MemoryItem | SkillItem) => {
    const answered = replies.has(messageId);
    const at = entries.findIndex((entry) =>
      answered ? entry.kind === "message" && replyId(entry) === messageId : entry.seq > seq,
    );
    return { answered: answered && at >= 0, index: at < 0 ? entries.length : at };
  };
  // The skills a reply used stand above the work it did by them.
  for (const notice of usedSkills(items)) {
    const place = placeOf(notice);
    let { index } = place;
    if (place.answered)
      while (["agents", "chatWork"].includes(entries[index - 1]?.kind ?? "")) index--;
    insert(index, notice);
  }
  // What a reply changed in memory stands between its work and what it says.
  const notices = memoryNotices(items, live ? lastOutcome : items.length);
  for (const notice of notices) insert(placeOf(notice).index, notice);
  // What a turn wrote stays in view right after its work, above what the turn says of it.
  for (const { messageId, ...written } of writtenDocuments(items)) {
    const at = entries.findLastIndex((entry) => holds(entry, messageId));
    if (at >= 0) insert(at + 1, { kind: "documents", ...written }, at < liveFrom);
  }
  const updating = notices.some(({ update }) => !update);
  const current = live ? takeCurrent(entries, liveFrom) : undefined;
  return {
    entries,
    /** The run the agent is at. It stands in the line that says what the agent does. */
    current,
    thinking: thinking && !updating,
    liveFrom,
    /** The list of the turn that is still going. It stands below all of its work. */
    checklist: openChecklist(items, replies),
  };
}

/**
 * Takes the run of calls that nothing was said after out of the rows. It would otherwise come and
 * go above what stands below it as each call starts and ends. It settles once something follows.
 */
function takeCurrent(entries: ThreadEntry[], liveFrom: number): ToolRunEntry | undefined {
  // What it wrote or remembered on the way is in view by itself.
  const at = entries.findLastIndex(({ kind }) => kind !== "documents" && kind !== "memory");
  const entry = entries[at];
  if (at < liveFrom || entry?.kind !== "tools") return undefined;
  entries.splice(at, 1);
  return entry;
}

/** The checklist of the last turn, while that has neither ended nor been answered. */
function openChecklist(items: readonly TimelineItem[], replies: ReadonlyMap<string, Reply>) {
  const list = items
    .slice(items.findLastIndex(beginsTurn) + 1)
    .findLast((item): item is ChecklistItem => item.kind === "checklist");
  return list && !replies.has(list.messageId) ? list : undefined;
}

/** One notice for each reply that used skills. A turn that started again used the same ones. */
function usedSkills(items: readonly TimelineItem[]) {
  const notices = new Map<string, SkillItem>();
  for (const item of items) {
    if (item.kind !== "skill") continue;
    const key = item.messageId ?? String(item.seq);
    const known = notices.get(key);
    if (known) known.names = [...new Set([...known.names, ...item.names])];
    else notices.set(key, { ...item });
  }
  return [...notices.values()];
}

/**
 * One notice for each reply that changed memory, however many calls that took. A call that
 * never finished is still at it only after `ended`, where the last turn that is over ends.
 */
function memoryNotices(items: readonly TimelineItem[], ended: number) {
  const notices = new Map<string, MemoryItem>();
  for (const [index, item] of items.entries()) {
    if (item.kind !== "memory" || (!item.update && index <= ended)) continue;
    const key = item.messageId ?? String(item.seq);
    const known = notices.get(key);
    const { update } = item;
    if (!known) notices.set(key, { ...item });
    else if (update && known.update)
      known.update = {
        saved: [...new Set([...known.update.saved, ...update.saved])],
        forgotten: known.update.forgotten + update.forgotten,
      };
    else if (update) known.update = update;
  }
  return [...notices.values()];
}

/** The event that ended the turn this entry closes. */
const endOf = (entry: ThreadEntry) =>
  entry.kind === "message"
    ? entry.completion?.seq
    : entry.kind === "outcome"
      ? entry.seq
      : undefined;

/**
 * Where the files saved at `seq` are listed: after everything the turn that saved them came to.
 * Files that changed after a turn, or without a known time, are listed after the last one.
 */
export function filesIndex(entries: readonly ThreadEntry[], seq = Infinity, live = false) {
  const ended = entries.findIndex((entry) => (endOf(entry) ?? 0) > seq);
  if (ended < 0 && !live) return entries.length;
  let at = (ended < 0 ? entries.findLastIndex((entry) => endOf(entry)) : ended) + 1;
  // The link to what the turn pushed is part of its answer.
  while (entries[at]?.kind === "publication") at++;
  return at;
}

/** The documents each turn saved, under the tool call that saved its first. */
function writtenDocuments(items: readonly TimelineItem[]) {
  const turns = new Map<string, Base & { messageId: string; documents: WrittenDocument[] }>();
  for (const item of items) {
    if (item.kind !== "tool" || !item.document || !item.messageId) continue;
    const { document, messageId, seq, at } = item;
    const turn = turns.get(messageId) ?? { messageId, seq, at, documents: [] };
    const known = turn.documents.findIndex(({ id }) => id === document.id);
    if (known < 0) turn.documents.push(document);
    else turn.documents[known] = document;
    turns.set(messageId, turn);
  }
  return [...turns.values()];
}

/** Whether an entry lists a document that this turn saved. */
const holds = (entry: ThreadEntry, messageId: string): boolean =>
  entry.kind === "work"
    ? entry.items.some((item) => holds(item, messageId))
    : (entry.kind === "tools" || entry.kind === "chatWork") &&
      entry.tools.some((tool) => tool.document && tool.messageId === messageId);
