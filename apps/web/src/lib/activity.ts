/**
 * What a task's events say its agents are doing. Pure: events in, view state out.
 * Event payloads are not part of the API contract, so every field is read defensively.
 */
import {
  decisionOption,
  directDecisionPrompt,
  EFFORTS,
  type DecisionPrompt,
} from "@af/core/domain";
import {
  agentContextSchema,
  agentMessageSchema,
  agentRefSchema,
  chatFileLimits,
  checklistDone,
  conversationEventSchema,
  documentRefSchema,
  memoryUpdateSchema,
  publicationEventSchema,
  skillDraftRefSchema,
  type PublicationEvent,
  draftEventSchema,
  executionPayloadSchema,
  type ExecutionPayload,
  type ExecutionCommand,
  type ExecutionResult,
  type FileCitation,
  type AgentContext,
  type AgentRef,
  type Checklist,
  type DocumentRef,
  type MemoryUpdate,
  type EventDto,
  type MessageTurn,
} from "@af/core/api-contract";

import { taskTarget } from "./format";
import { SETUP_STEPS } from "./steps";

type Payload = Record<string, unknown>;

export type AgentRole = "author" | "reviewer";
export const AGENT_ROLES: readonly AgentRole[] = ["author", "reviewer"];

function str(p: Payload, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = p[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function num(p: Payload, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = p[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

export interface MessageFiles {
  taskId: string;
  seq: number;
  count: number;
}

export function messageFiles(event?: EventDto): MessageFiles | undefined {
  const count = event && num(event.payload, "fileCount");
  if (event && count && Number.isInteger(count) && count > 0 && count <= chatFileLimits.count)
    return { taskId: event.taskId, seq: event.seq, count };
  return undefined;
}

function isRecord(value: unknown): value is Payload {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function roleOf(p: Payload): AgentRole | undefined {
  const role = str(p, "role", "agent");
  return AGENT_ROLES.find((known) => known === role);
}

const STEP_AGENT: Record<string, AgentRole | undefined> = {
  implement: "author",
  review: "reviewer",
};

export interface ToolResult {
  status: string;
  failed: boolean;
  durationMs: number | undefined;
  output: string | undefined;
}

export interface CheckResult {
  command: string;
  passed: boolean;
  failedOnBase: boolean;
  durationMs: number | undefined;
  output: string | undefined;
}

export interface Finding {
  id: string | undefined;
  severity: string;
  title: string;
  where: string | undefined;
}

export interface ReviewRound {
  round: number | undefined;
  maxRounds: number | undefined;
  verdict: string | undefined;
  advisory: boolean;
  summary: string | undefined;
  findings: Finding[];
}

export interface SandboxStats {
  cpuPercent: number | undefined;
  cpus: number | undefined;
  memUsedMb: number;
  memTotalMb: number;
  oomKills: number;
}

function writtenDocument({ seq, payload }: EventDto): WrittenDocument | undefined {
  const document = documentRefSchema.safeParse(payload["document"]).data;
  return document && { ...document, saved: seq };
}

function toolResult(p: Payload): ToolResult {
  const exitCode = num(p, "exitCode");
  const timedOut = p["timedOut"] === true;
  return {
    status: timedOut
      ? "timed out"
      : exitCode !== undefined
        ? `exit ${exitCode}`
        : p["isError"] === true
          ? "error"
          : "ok",
    failed: timedOut || p["isError"] === true || (exitCode !== undefined && exitCode !== 0),
    durationMs: num(p, "durationMs"),
    output: str(p, "outputTail"),
  };
}

function checkResult(p: Payload): CheckResult {
  return {
    command: str(p, "command") ?? "check",
    passed: p["passed"] === true,
    failedOnBase: p["failedOnBase"] === true,
    durationMs: num(p, "durationMs"),
    output: str(p, "output"),
  };
}

function reviewRound(p: Payload): ReviewRound {
  const findings = (Array.isArray(p["findings"]) ? p["findings"] : []).filter(isRecord);
  return {
    round: num(p, "round"),
    maxRounds: num(p, "maxRounds"),
    verdict: str(p, "verdict"),
    advisory: p["advisory"] === true,
    summary: str(p, "summary"),
    findings: findings.map((finding) => {
      const file = str(finding, "file");
      const line = num(finding, "line");
      return {
        id: str(finding, "id", "findingId"),
        severity: str(finding, "severity") ?? "?",
        title: str(finding, "title") ?? "(untitled)",
        where: file ? `${file}${line !== undefined ? `:${line}` : ""}` : undefined,
      };
    }),
  };
}

function sandboxStats(p: Payload): SandboxStats | undefined {
  const used = num(p, "memUsedMb");
  const total = num(p, "memTotalMb");
  if (used === undefined || total === undefined) return undefined;
  return {
    cpuPercent: num(p, "cpuPercent"),
    cpus: num(p, "cpus"),
    memUsedMb: used,
    memTotalMb: total,
    oomKills: num(p, "oomKills") ?? 0,
  };
}

export interface ChangeCounts {
  files: number;
  additions: number;
  deletions: number;
}

function changeCounts(p: Payload): ChangeCounts {
  return {
    files: num(p, "files") ?? 0,
    additions: num(p, "additions") ?? 0,
    deletions: num(p, "deletions") ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Activity: the live summary in each active task row
// ---------------------------------------------------------------------------

export interface Activity {
  queuedMessages: ({ seq: number; text: string } & Pick<MessageTurn, "model" | "effort">)[];
  /** The last usage an agent reported. It outlives the run, so an idle chat still shows it. */
  context?: AgentContext | undefined;
  /** The step in progress, as the pipeline names it: container, resolve, workspace, setup, implement, verify, review, publish. */
  step: string | undefined;
  stepStartedAt: string | undefined;
  /** The agent that last did something, or that the current step belongs to. */
  agent: AgentRole | undefined;
  lastMessage: { role: AgentRole | undefined; text: string; at: string } | undefined;
  /** The tool call in flight or just ended. */
  tool:
    { role: AgentRole | undefined; name: string; summary: string; running: boolean } | undefined;
  toolCalls: number;
  checks: CheckResult[];
  rounds: ReviewRound[];
  reviewRound: { round: number | undefined; maxRounds: number | undefined } | undefined;
  sandbox: SandboxStats | undefined;
  /** The size of the change as last saved. A new object each time it is saved. */
  changes: ChangeCounts | undefined;
  lastEventAt: string | undefined;
}

export function emptyActivity(): Activity {
  return {
    queuedMessages: [],
    step: undefined,
    stepStartedAt: undefined,
    agent: undefined,
    lastMessage: undefined,
    tool: undefined,
    toolCalls: 0,
    checks: [],
    rounds: [],
    reviewRound: undefined,
    sandbox: undefined,
    changes: undefined,
    lastEventAt: undefined,
  };
}

/** Usage stays known once an agent stops, but nothing is being compacted any more. */
const atRest = (context: AgentContext | undefined) =>
  context?.compacting ? { ...context, compacting: false } : context;

/** Returns a new activity; the one passed in is not changed. */
export function applyEvent(previous: Activity, event: EventDto): Activity {
  const p = event.payload;
  const next: Activity = { ...previous, lastEventAt: event.createdAt };
  switch (event.type) {
    case "message.queued":
      // What another agent wrote waits its turn too, but it is not the person's to edit.
      if (typeof p.text === "string" && !p.from)
        next.queuedMessages = [
          ...previous.queuedMessages,
          {
            seq: event.seq,
            text: p.text,
            model: str(p, "model"),
            effort: EFFORTS.find((effort) => effort === p.effort),
          },
        ];
      break;
    case "message.edited": {
      const { queuedSeq, text } = p;
      if (typeof text === "string")
        next.queuedMessages = previous.queuedMessages.map((m) =>
          m.seq === queuedSeq ? { ...m, text } : m,
        );
      break;
    }
    case "message.removed":
    case "user.message":
      if (p.queuedSeq)
        next.queuedMessages = previous.queuedMessages.filter((m) => m.seq !== p.queuedSeq);
      if (p.queuedCount) next.queuedMessages = [];
      break;
    case "publication": {
      const data = publicationEventSchema.safeParse(p).data;
      if (data) next.step = "publication." + data.phase;
      break;
    }
    case "draft": {
      const data = draftEventSchema.safeParse(p).data;
      if (data) {
        next.step = "draft." + data.phase;
        next.stepStartedAt = event.createdAt;
      }
      break;
    }
    case "execution": {
      const payload = executionPayloadSchema.safeParse(p).data;
      if (payload && payload.phase !== "output") {
        next.step = "execution." + payload.phase;
        next.stepStartedAt = event.createdAt;
      }
      break;
    }
    case "step.started": {
      const step = str(p, "step", "name") ?? "step";
      next.context = atRest(previous.context);
      next.step = step;
      next.stepStartedAt = event.createdAt;
      next.agent = STEP_AGENT[step];
      next.tool = undefined;
      if (step === "verify") next.checks = [];
      if (step === "review") {
        next.reviewRound = { round: num(p, "round"), maxRounds: num(p, "maxRounds") };
      }
      break;
    }
    case "agent.message": {
      const role = roleOf(p);
      const text = str(p, "text", "message", "content");
      if (role) next.agent = role;
      if (text) next.lastMessage = { role, text, at: event.createdAt };
      break;
    }
    case "agent.tool": {
      const role = roleOf(p);
      if (role) next.agent = role;
      const name = str(p, "tool", "name") ?? "tool";
      if (p["messageId"]) next.step = p["phase"] === "finished" ? "answer" : "inspect";
      if (p["phase"] === "finished") {
        if (previous.tool && previous.tool.name === name) {
          next.tool = { ...previous.tool, running: false };
        }
      } else {
        next.tool = {
          role,
          name,
          summary: str(p, "summary", "command", "path") ?? "",
          running: true,
        };
        next.toolCalls = previous.toolCalls + 1;
      }
      break;
    }
    case "verify.result":
      next.checks = [...previous.checks, checkResult(p)];
      break;
    case "review.round":
      next.rounds = [...previous.rounds, reviewRound(p)];
      break;
    case "step.finished":
      next.context = atRest(previous.context);
      break;
    case "task.status":
      if (p["status"] !== "running") next.context = atRest(previous.context);
      break;
    case "task.log": {
      if (p["kind"] === "agent.context") {
        const snapshot = agentContextSchema.safeParse(p);
        // A chat turn reports its usage before its first message says who is working.
        if (snapshot.success && (!next.agent || snapshot.data.role === next.agent))
          next.context = snapshot.data;
      } else if (p["kind"] === "agent.timing") next.context = atRest(previous.context);
      else if (p["kind"] === "sandbox.stats") next.sandbox = sandboxStats(p) ?? previous.sandbox;
      else if (p["kind"] === "changes") next.changes = changeCounts(p);
      break;
    }
    case "input.requested":
    case "task.completed":
    case "task.failed":
    case "task.cancelled":
      if (event.type === "task.cancelled") next.queuedMessages = [];
      // Nobody is working any more.
      next.context = atRest(previous.context);
      next.step = undefined;
      next.agent = undefined;
      next.tool = undefined;
      next.sandbox = undefined;
      break;
    default:
      break;
  }
  return next;
}

export function summarize(events: readonly EventDto[]): Activity {
  return events.reduce(applyEvent, emptyActivity());
}

// ---------------------------------------------------------------------------
// Timeline: one entry per thing worth a row in the task's history
// ---------------------------------------------------------------------------

interface Base {
  seq: number;
  at: string;
}

interface AnsweredQuestion {
  question: string;
  answer: string;
  note?: string;
}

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
/** A document as a save left it. `saved` tells apart the saves that fill in one version. */
export type WrittenDocument = DocumentRef & { saved: number };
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

/** What one reply changed about what is remembered of the reader. IDs only: the texts are read apart. */
type MemoryItem = Base & {
  kind: "memory";
  messageId?: string | undefined;
  /** Absent while the change is being made. */
  update?: MemoryUpdate;
};

/** The skills one reply took up by itself, by name. */
type SkillItem = Base & {
  kind: "skill";
  messageId?: string | undefined;
  names: string[];
};

/** Sub-agents started one after another, kept in view as one line. */
/** The steps of one turn as they stand, from the first time the agent listed them. */
type ChecklistItem = Base & {
  kind: "checklist";
  messageId: string;
  checklist: Checklist;
  /** When its turn began. */
  since: string;
};
type AgentsItem = Base & {
  kind: "agents";
  messageId?: string | undefined;
  agents: SpawnedAgent[];
};

/** What an older answer proposed, by ID. Since 2026-12-26 the text is a part of the answer. */
type OlderProposalIds = { taskId: string; ids: string[] };

type PublicationItem = Base & {
  kind: "publication";
  receipt: PublicationEvent;
  startedAt: string;
};

export type TimelineItem =
  | PublicationItem
  | AgentsItem
  | ChecklistItem
  | MemoryItem
  | SkillItem
  | (Base & {
      /** What a sub-agent sent back: its report when a turn ended, a question or a note. */
      kind: "agentMessage";
      from: { taskId: string; name: string; ordinal: number };
      text: string;
      report?: { outcome: "completed" | "failed" | "cancelled"; turn: number } | undefined;
      /** It passed this on and needs no answer. */
      note?: true | undefined;
    })
  | CommandItem
  | (Base &
      (
        | { kind: "step"; step: string; detail: string | undefined }
        | {
            kind: "message";
            role: AgentRole | undefined;
            text: string;
            conversation?: boolean;
            completion?: {
              id: string;
              seq: number;
              at: string;
              totalMs?: number | undefined;
              citations: FileCitation[];
              pluginActions?: OlderProposalIds;
              /** The skill an older turn wrote. */
              skillDraft?: { taskId: string; id: string };
              /** What it said while working, before the answer. */
              narration?: string;
            };
            /** While it streams: where the text after its latest tool call or command starts. */
            answer?: { id: string; from: number; at: string };
            /** A sentence the agent wrote before a group of tool calls, with the reply it belongs to. */
            note?: string;
            submitted?: boolean;
            submission?: string;
            unanswered?: string;
          }
        | {
            kind: "tool";
            messageId?: string | undefined;
            role: AgentRole | undefined;
            name: string;
            summary: string;
            result: ToolResult | undefined;
            /** The sub-agent a message was for. */
            agent?: AgentRef;
            /** The version of a document it saved. */
            document?: WrittenDocument;
            /** The skill it wrote, in older chats. */
            skillDraft?: string;
          }
        | { kind: "checks"; checks: CheckResult[] }
        | { kind: "review"; review: ReviewRound }
        | {
            kind: "user";
            text: string;
            steer: boolean;
            automatic: boolean;
            /** Written by the agent of the chat that started this sub-agent, not by the person. */
            fromParent?: boolean;
            sideChatId?: string;
            files?: MessageFiles;
            modelChange?: { from: string; to: string };
          }
        | { kind: "question"; question: string }
        | {
            kind: "answer";
            requestedAt?: string;
            text: string | undefined;
            responses?: AnsweredQuestion[];
          }
        | { kind: "repo"; target: string; reason: string | undefined }
        | { kind: "pr"; updated: boolean; url: string | undefined; number: number | undefined }
        | { kind: "branch"; updated: boolean; branch: string; url: string | undefined }
        | { kind: "log"; text: string; timing?: boolean }
        | {
            kind: "outcome";
            outcome: "completed" | "failed" | "cancelled";
            text: string | undefined;
          }
      ));

function stepDetail(p: Payload): string | undefined {
  const round = num(p, "round");
  const maxRounds = num(p, "maxRounds");
  const pass = num(p, "pass");
  const parts = [
    round !== undefined
      ? `round ${round}${maxRounds !== undefined ? ` of ${maxRounds}` : ""}`
      : undefined,
    p["advisory"] === true ? "advisory" : undefined,
    pass !== undefined && pass > 1 ? `pass ${pass}` : undefined,
    str(p, "repo"),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : undefined;
}

export function readDecisionPrompt(value: unknown): DecisionPrompt | undefined {
  if (!isRecord(value)) return;
  const question = str(value, "question");
  const accept = str(value, "accept");
  const fix = str(value, "fix");
  return question && accept && fix ? { question, accept, fix } : undefined;
}

// Multi-question clarifications are saved as Markdown prompts and a numbered
// reply. Older clients also allow a single free-form answer to the whole set.
function clarificationResponses(prompt: string, text: string): AnsweredQuestion[] | undefined {
  const blocks = prompt.split(/\n\n(?=\*\*)/);
  if (blocks.length < 2) return;
  const questions: string[] = [];
  for (const block of blocks) {
    const heading = block.split("\n\n- ", 1)[0]!;
    if (!heading.startsWith("**") || !heading.endsWith("**")) return;
    questions.push(heading.slice(2, -2));
  }
  const answers = text.split(/\n(?=\d+\. )/);
  if (
    answers.length !== questions.length ||
    !answers.every((line, i) => line.startsWith(`${i + 1}. `))
  ) {
    return [{ question: questions.join("\n\n"), answer: text }];
  }
  return questions.map((question, i) => ({
    question,
    answer: answers[i]!.replace(/^\d+\. /, ""),
  }));
}

function answeredQuestions(
  answer: Payload,
  request: Payload | undefined,
  titles: Map<string, string>,
  prompts: Map<string, DecisionPrompt>,
): AnsweredQuestion[] {
  const question = request && str(request, "question");
  if (Array.isArray(answer["decisions"])) {
    // Check failures may only appear in the saved escalation, not in a review round.
    const lines = question?.split("\n") ?? [];
    return answer["decisions"].filter(isRecord).flatMap((d) => {
      const id = str(d, "findingId");
      const decision = str(d, "decision");
      if (!id || (decision !== "fix" && decision !== "accept")) return [];
      const index = lines.findIndex((line) => line.startsWith(id + " ["));
      const title = titles.get(id) ?? lines[index]?.replace(/^\S+ \[[^\]]+\] /, "") ?? id;
      const note = str(d, "note");
      const prompt = prompts.get(id);
      // Older request events stored only the two positions below the finding title.
      const positions = index < 0 ? [] : lines.slice(index + 1, index + 3);
      const proposed = positions[0]?.match(/^ {2}(?:Reviewer|Check): (.+)$/)?.[1];
      const current = positions[1]?.match(
        /^ {2}Author: (?:Disputes it: |Says it is fixed: )?(.+)$/,
      )?.[1];
      return [
        {
          question: prompt?.question ?? title,
          // The custom input submits its instructions as the note on a fix decision.
          answer:
            decision === "accept"
              ? (prompt?.accept ??
                (current && current !== "No answer yet."
                  ? decisionOption(current, "accept")
                  : "Keep as is"))
              : (note ?? prompt?.fix ?? (proposed ? decisionOption(proposed, "fix") : "Fix it")),
          ...(decision === "accept" && note ? { note } : {}),
        },
      ];
    });
  }
  const choice = str(answer, "choice");
  const options = request?.["options"];
  const option = Array.isArray(options)
    ? options.filter(isRecord).find((o) => o["id"] === choice)
    : undefined;
  const label = (option && str(option, "label")) ?? choice;
  const text = str(answer, "text", "answer");
  if (request?.["kind"] === "clarification" && question && text && !label) {
    const responses = clarificationResponses(question, text);
    if (responses) return responses;
  }
  const value = label ?? text;
  return question && value
    ? [{ question, answer: value, ...(label && text ? { note: text } : {}) }]
    : [];
}

export function buildTimeline(events: readonly EventDto[]): TimelineItem[] {
  const titles = new Map<string, string>();
  const prompts = new Map<string, DecisionPrompt>();
  let pending: { id: string; payload: Payload; index: number } | undefined;
  const items: TimelineItem[] = [];
  const edits = new Map<string, CommandItem["edits"]>();
  const commands = new Map<string, CommandItem>();
  let submission: number | undefined;
  let answer: { id: string; item: Extract<TimelineItem, { kind: "message" }> } | undefined;
  const worked = new Set<string>();
  let turnAt = events[0]?.createdAt;
  /** Any text after this work could be the answer. */
  function work(id: string | undefined, at: string) {
    if (!id) return;
    worked.add(id);
    if (answer?.id === id) answer.item.answer = { id, from: answer.item.text.length, at };
  }
  // Some historical tool events have a step number to distinguish concurrent calls.
  const openTools = new Map<ToolItem, string | number | undefined>();
  const openSpawns = new Map<string | number | undefined, SpawnedAgent>();
  const openMemory = new Map<string | number | undefined, MemoryItem>();
  for (const event of events) {
    const p = event.payload;
    const base = { seq: event.seq, at: event.createdAt };
    if (
      event.type === "step.started" ||
      (event.type === "task.status" && p["status"] === "queued")
    ) {
      openTools.clear();
      openSpawns.clear();
    }
    switch (event.type) {
      case "publication": {
        const receipt = publicationEventSchema.safeParse(p).data;
        if (receipt) {
          // One that is part of an answer can have messages and work after its first event.
          const known = items.findLast(
            (one): one is PublicationItem =>
              one.kind === "publication" && one.receipt.id === receipt.id,
          );
          const item: PublicationItem =
            known && (receipt.answer || known === items.at(-1))
              ? known
              : { ...base, kind: "publication", receipt, startedAt: base.at };
          if (item !== known) items.push(item);
          item.receipt = receipt;
          item.at = base.at;
        }
        break;
      }
      case "draft": {
        const data = draftEventSchema.safeParse(p).data;
        if (data?.executionId && data.files) edits.set(data.executionId, data.files);
        const item = data?.executionId && commands.get(data.executionId);
        if (
          item &&
          !item.result &&
          (data?.phase === "restoring" || data?.phase === "editing" || data?.phase === "capturing")
        ) {
          item.draftStep = data.phase;
          item.phaseAt = event.createdAt;
        }
        break;
      }
      case "execution": {
        const data = executionPayloadSchema.safeParse(p).data;
        if (!data) break;
        if (data.phase === "requested") {
          work(data.messageId, event.createdAt);
          const item: CommandItem = {
            ...base,
            kind: "execution",
            id: data.executionId,
            messageId: data.messageId,
            operation: data.operation,
            edits: edits.get(data.executionId),
            baseline: data.baseline,
            revision: data.draftRevision,
            sha: data.revision.sha,
            headSha: data.headSha,
            phase: data.phase,
            output: "",
          };
          commands.set(item.id, item);
          items.push(item);
        } else {
          const item = commands.get(data.executionId);
          if (!item || item.result) break;
          if (data.phase === "output") {
            item.output += data.text;
            break;
          }
          item.phase = data.phase;
          item.startingServices = data.phase === "services" ? data.services : undefined;
          if ("result" in data) {
            item.result = data.result;
          } else {
            item.phaseAt = event.createdAt;
            item.draftStep = undefined;
            item.progress = data.phase === "setup" ? data.progress : undefined;
            if (data.phase === "copying") {
              item.setupMs = data.setupMs;
              item.restoreMs = data.restoreMs;
            }
          }
        }
        break;
      }
      case "step.started":
        items.push({
          ...base,
          kind: "step",
          step: str(p, "step", "name") ?? "step",
          detail: stepDetail(p),
        });
        break;
      case "step.finished": {
        const text = str(p, "summary");
        if (p["step"] === "implement" && text) {
          // Some agents submit without any progress messages. Show their work during review.
          submission = items.length;
          items.push({ ...base, kind: "message", role: "author", text, submitted: true });
        }
        break;
      }
      case "task.status": {
        // A fresh lease restarts this same answer. Retire only its abandoned prefix.
        if (answer && p["messageId"] === answer.id) {
          items.splice(items.indexOf(answer.item), 1);
          answer = undefined;
        }
        break;
      }
      case "agent.message": {
        const id = str(p, "messageId");
        if (id && typeof p["text"] === "string" && p["note"] === true) {
          // The sentence streamed as if it were the answer. It stays where it was said,
          // and a fresh lease no longer takes it away.
          if (answer?.id === id) {
            answer.item.text = p["text"];
            answer.item.note = id;
            delete answer.item.answer;
            answer = undefined;
          } else
            items.push({
              ...base,
              kind: "message",
              role: "author",
              conversation: true,
              text: p["text"],
              note: id,
            });
          worked.add(id);
          break;
        }
        if (id && typeof p["text"] === "string") {
          if (answer?.id === id) {
            const { item } = answer;
            if (item.answer?.from === item.text.length) item.answer.at = event.createdAt;
            item.text += p["text"];
          } else {
            answer = {
              id,
              item: {
                ...base,
                kind: "message",
                role: "author",
                conversation: true,
                text: p["text"],
                ...(worked.has(id) && { answer: { id, from: 0, at: event.createdAt } }),
              },
            };
            items.push(answer.item);
          }
          break;
        }
        const text = str(p, "text", "message", "content");
        if (text) items.push({ ...base, kind: "message", role: roleOf(p), text });
        break;
      }
      case "agent.checklist": {
        const update = conversationEventSchema.safeParse(event).data;
        if (update?.type !== "agent.checklist") break;
        const { messageId, intro, steps, done } = update.payload;
        const checklist = { ...(intro && { intro }), steps, done };
        // The last step is checked off with the answer, so that ends nothing the agent says.
        if (!checklistDone(checklist)) work(messageId, event.createdAt);
        const known = items.findLast(
          (item): item is ChecklistItem =>
            item.kind === "checklist" && item.messageId === messageId,
        );
        if (known) known.checklist = checklist;
        else
          items.push({
            ...base,
            kind: "checklist",
            messageId,
            checklist,
            since: turnAt ?? base.at,
          });
        break;
      }
      case "agent.tool": {
        const role = roleOf(p);
        const name = str(p, "tool", "name") ?? "tool";
        const index = str(p, "toolCallId") ?? num(p, "stepIndex");
        if (name === "spawn_agent") {
          // Never folded away with the other tool calls: these are chats to go and look at.
          if (p["phase"] === "finished") {
            const spawned = openSpawns.get(index);
            if (!spawned) break;
            openSpawns.delete(index);
            const agent =
              p["isError"] === true ? undefined : agentRefSchema.safeParse(p["agent"]).data;
            if (agent) spawned.agent = agent;
            else {
              spawned.failed = true;
              spawned.error = str(p, "error");
            }
            break;
          }
          const messageId = str(p, "messageId");
          work(messageId, event.createdAt);
          const spawned: SpawnedAgent = {
            seq: event.seq,
            name: str(p, "summary")?.replace(/^Start sub-agent /, "") ?? "Sub-agent",
          };
          openSpawns.set(index, spawned);
          const last = items.at(-1);
          if (last?.kind === "agents" && last.messageId === messageId) last.agents.push(spawned);
          else items.push({ ...base, kind: "agents", messageId, agents: [spawned] });
          break;
        }
        if (name === "use_skill") {
          const messageId = str(p, "messageId");
          const used = str(p, "summary");
          if (p["phase"] !== "finished") work(messageId, event.createdAt);
          else if (used && p["isError"] !== true)
            items.push({ ...base, kind: "skill", messageId, names: [used] });
          break;
        }
        if (name === "update_memory") {
          // Always in view, like sub-agents: people should notice what is remembered of them.
          if (p["phase"] !== "finished") {
            const messageId = str(p, "messageId");
            work(messageId, event.createdAt);
            const item: MemoryItem = { ...base, kind: "memory", messageId };
            openMemory.set(index, item);
            items.push(item);
            break;
          }
          const item = openMemory.get(index);
          if (!item) break;
          openMemory.delete(index);
          const update =
            p["isError"] === true ? null : memoryUpdateSchema.safeParse(p["memory"]).data;
          // Nothing was changed. If they asked for it, the answer says why.
          if (update) item.update = update;
          else items.splice(items.indexOf(item), 1);
          break;
        }
        if (p["phase"] === "finished") {
          for (const [tool, stepIndex] of openTools) {
            if (tool.role !== role || tool.name !== name || stepIndex !== index) continue;
            tool.result = toolResult(p);
            const agent = agentRefSchema.safeParse(p["agent"]).data;
            if (agent) tool.agent = agent;
            const document = writtenDocument(event);
            if (document && !tool.result.failed) tool.document = document;
            const draft = skillDraftRefSchema.safeParse(p["skillDraft"]).data;
            if (draft && !tool.result.failed) tool.skillDraft = draft.id;
            openTools.delete(tool);
            break;
          }
        } else {
          work(str(p, "messageId"), event.createdAt);
          const tool: ToolItem = {
            ...base,
            kind: "tool",
            messageId: str(p, "messageId"),
            role,
            name,
            summary: str(p, "summary", "command", "path") ?? "",
            result: undefined,
          };
          // A new document opens as soon as it has a title, while the rest is being written.
          const document = writtenDocument(event);
          if (document) tool.document = document;
          openTools.set(tool, index);
          items.push(tool);
        }
        break;
      }
      case "verify.result": {
        const last = items[items.length - 1];
        if (last?.kind === "checks") last.checks.push(checkResult(p));
        else items.push({ ...base, kind: "checks", checks: [checkResult(p)] });
        break;
      }
      case "review.round": {
        const review = reviewRound(p);
        if (Array.isArray(p["decisionPrompts"])) {
          for (const entry of p["decisionPrompts"].filter(isRecord)) {
            const id = str(entry, "findingId");
            const prompt = readDecisionPrompt(entry);
            if (id && prompt) prompts.set(id, directDecisionPrompt(prompt));
          }
        }
        for (const finding of review.findings)
          if (finding.id) titles.set(finding.id, finding.title);
        items.push({ ...base, kind: "review", review });
        break;
      }
      case "user.message": {
        if (p["steer"] !== true) turnAt = event.createdAt;
        const text = str(p, "text", "message");
        const from = str(p, "previousModel");
        const to = str(p, "model");
        const sent = agentMessageSchema.safeParse(p).data;
        if (sent?.from.kind === "agent") {
          // A sub-agent wrote this, so it does not read as the person's own message.
          const { taskId, name, ordinal } = sent.from;
          items.push({
            ...base,
            kind: "agentMessage",
            from: { taskId, name, ordinal },
            text: sent.text,
            report: sent.report,
            ...(sent.note && { note: sent.note }),
          });
          break;
        }
        if (text)
          items.push({
            ...base,
            kind: "user",
            ...(typeof p.sideChatId === "string" && { sideChatId: p.sideChatId }),
            files: messageFiles(event),
            ...(from && to && from !== to && !p.steer && { modelChange: { from, to } }),
            text,
            steer: p["steer"] === true,
            automatic: p["source"] === "automatic",
            ...(sent?.from.kind === "parent" && { fromParent: true }),
          });
        break;
      }
      case "draft.confirmed": {
        const text = str(p, "text");
        if (text) items.push({ ...base, kind: "user", text, steer: false, automatic: false });
        break;
      }
      case "input.requested": {
        const id = str(p, "inputId");
        pending = id ? { id, payload: p, index: items.length } : undefined;
        items.push({
          ...base,
          kind: "question",
          question: str(p, "question") ?? "Waiting for input",
        });
        break;
      }
      case "input.answered": {
        const id = str(p, "inputId");
        const request = pending?.id === id ? pending : undefined;
        const answer = isRecord(p["answer"]) ? p["answer"] : p;
        const responses = answeredQuestions(answer, request?.payload, titles, prompts);
        const question =
          responses.length && request ? items.splice(request.index, 1)[0] : undefined;
        if (request) pending = undefined;
        items.push({
          ...base,
          kind: "answer",
          ...(question && { requestedAt: question.at }),
          text:
            responses.length && !Array.isArray(answer["decisions"])
              ? undefined
              : str(answer, "text", "choice", "answer"),
          ...(responses.length ? { responses } : {}),
        });
        break;
      }
      case "repo.resolved": {
        if (p["messageId"]) break;
        const tla = str(p, "tla", "tlaKey");
        const repo = str(p, "repo", "repoName");
        items.push({
          ...base,
          kind: "repo",
          target:
            taskTarget({
              tla: tla ?? null,
              repo: repo ?? null,
              repoSlug: str(p, "slug", "repoSlug") ?? null,
            }) ?? "repository",
          reason: str(p, "reason"),
        });
        break;
      }
      case "pr.opened":
      case "pr.updated":
        items.push({
          ...base,
          kind: "pr",
          updated: event.type === "pr.updated",
          url: str(p, "url"),
          number: num(p, "number"),
        });
        break;
      case "branch.pushed":
        items.push({
          ...base,
          kind: "branch",
          updated: p["updated"] === true,
          branch: str(p, "branch") ?? "branch",
          url: str(p, "url"),
        });
        break;
      case "task.log": {
        if (
          p["kind"] === "sandbox.stats" ||
          p["kind"] === "changes" ||
          p["kind"] === "agent.context"
        )
          break;
        const text = str(p, "message", "text");
        const timing = p["kind"] === "agent.timing" || p["kind"] === "task.timing";
        if (text) items.push({ ...base, kind: "log", text, ...(timing && { timing }) });
        break;
      }
      case "task.completed": {
        const summary = str(p, "summary", "message", "reason");
        const completed = conversationEventSchema.safeParse(event).data;
        const payload = completed?.type === "task.completed" ? completed.payload : undefined;
        // Cross-repository reads can hold the entire answer until access is rechecked.
        // In that case the completion is the first and only message for this turn.
        if (payload && answer?.id !== payload.messageId) {
          answer = {
            id: payload.messageId,
            item: {
              ...base,
              kind: "message",
              role: "author",
              conversation: true,
              text: payload.summary,
            },
          };
          items.push(answer.item);
        }
        if (answer && p["messageId"] === answer.id) {
          const { id } = answer;
          const narration = answer.item.text.slice(0, answer.item.answer?.from ?? 0).trim();
          // A turn has one draft, however often the agent rewrote it.
          const drafted = items.findLast(
            (item): item is ToolItem =>
              item.kind === "tool" && item.messageId === id && !!item.skillDraft,
          )?.skillDraft;
          delete answer.item.answer;
          if (summary) answer.item.text = summary;
          answer.item.completion = {
            ...base,
            id: answer.id,
            totalMs: payload?.timing?.totalMs,
            citations: payload?.citations ?? [],
            ...(narration && { narration }),
            ...(payload?.pluginActionIds?.length && {
              pluginActions: { taskId: event.taskId, ids: payload.pluginActionIds },
            }),
            ...(drafted && { skillDraft: { taskId: event.taskId, id: drafted } }),
          };
          answer = undefined;
          break;
        }
        // Move the last submission to the final reply when the pipeline repeats it.
        const reply = submission !== undefined ? items[submission] : undefined;
        if (submission !== undefined && reply?.kind === "message" && reply.text === summary)
          items.splice(submission, 1);
        submission = undefined;
        // A no-changes reason often repeats the reply. A patch reason can explain why it wasn't published.
        const reason = isRecord(p["result"]) ? str(p["result"], "reason") : undefined;
        items.push({
          ...base,
          kind: "outcome",
          outcome: "completed",
          text:
            summary && reason && summary.trim() !== reason.trim()
              ? `${summary}\n\n${reason}`
              : (summary ?? reason),
        });
        break;
      }
      case "task.failed":
        items.push({
          ...base,
          kind: "outcome",
          outcome: "failed",
          text: str(p, "error", "message", "reason"),
        });
        break;
      case "task.cancelled": {
        // A recovered clarification used to end in a completion event.
        const last = items.at(-1);
        if (last?.kind === "outcome" && last.outcome === "completed") {
          items[items.length - 1] = {
            kind: "message",
            role: "author",
            at: last.at,
            seq: last.seq,
            text: last.text ?? "",
          };
        }
        items.push({
          ...base,
          kind: "outcome",
          outcome: "cancelled",
          text: str(p, "reason", "message"),
        });
        break;
      }
      default:
        // task.created, task.status and types from a newer server: nothing to show.
        break;
    }
  }
  return items;
}

export type ToolItem = Extract<TimelineItem, { kind: "tool" }>;
type SetupItem = Extract<TimelineItem, { kind: "step" | "repo" | "log" }>;

export type ThreadEntry =
  | TimelineItem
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
        | { kind: "setup"; items: SetupItem[]; step: string }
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

/** Keep brief updates intact. A report usually opens with the result, then lists details. */
export function updatePreview(text: string): string | undefined {
  const body = text.trim();
  if (body.length <= 320 && body.split("\n").length <= 5) return;
  const lead = body.split(/\n\s*\n|\n(?=\s*(?:[-*+] |\d+\. ))/, 1)[0]!;
  if (lead.length <= 240) return lead;
  const sentence = lead.match(/^.{1,239}[.!?](?=\s)/su);
  return sentence?.[0] ?? lead;
}

/** What each publish button says to the agent for the person. */
export const publicationPrompts = {
  commit: "Commit these changes with a clear message and push them.",
  git: "Push these changes to a new branch with a clear commit message.",
  github: "Open a pull request with these changes.",
  gitlab: "Open a merge request with these changes.",
};
/** With what the buttons used to say, for the chats that have it. */
const publicationRequests = new Set([
  ...Object.values(publicationPrompts),
  "Commit and push the current changes to the existing branch.",
  "Push the current changes to a new branch.",
  "Create a pull request for the current changes.",
  "Create a merge request for the current changes.",
]);

/**
 * Agents sometimes say a line between tool calls. Text after a tool call is taken for the
 * answer once it is longer than this, or once the turn completes.
 */
const NARRATION_MAX = 160;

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

/** A turn's work, listed the way it was while the agent was still at it. */
function workRows(items: readonly TimelineItem[], id: string, narration?: string) {
  const rows: ThreadEntry[] = [];
  for (const item of items) {
    if (item.kind === "message") {
      if (item.note === id) rows.push(item);
      else if (narration && (item.completion?.id ?? item.answer?.id) === id)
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

/**
 * Fold routine activity in the conversation only. Container logs keep the individual events.
 * While `live`, text that may yet prove to be the answer is held back until that is known.
 */
export function threadEntries(items: readonly TimelineItem[], live = false) {
  const entries: ThreadEntry[] = [];
  let agentStart: number | undefined;
  // A follow-up can be live while earlier turns are already finished.
  const lastOutcome = items.findLastIndex((item) => item.kind === "outcome");
  // A streamed message can start before its last tool calls. Keep raw log order
  // intact and fold the tools and commands for a completed reply in the chat view.
  const finished = new Map<
    string,
    { tools: ToolItem[]; commands: CommandItem[]; checklist?: ChecklistItem }
  >();
  for (const item of items) {
    if (item.kind !== "message") continue;
    // The work is over when the answer starts, a few seconds before the turn completes.
    const id =
      item.completion?.id ??
      (item.answer && item.text.slice(item.answer.from).trim().length > NARRATION_MAX
        ? item.answer.id
        : undefined);
    if (id) finished.set(id, { tools: [], commands: [] });
  }
  const lastTurnEnd = items.findLastIndex(
    (item) =>
      item.kind === "outcome" ||
      item.kind === "question" ||
      item.kind === "answer" ||
      (item.kind === "user" && !item.steer),
  );
  /** The sub-agents each finished reply started, wherever in the reply it started them. */
  const started = new Map<string, AgentsItem[]>();
  /** The reply that started each sub-agent. */
  const startedBy = new Map<string, string>();
  const replied = new Set<string>();
  /** What each finished reply pushed on the way. */
  const pushed = new Map<string, PublicationItem[]>();
  /** Replies a sub-agent of their own wrote back to before they were given. */
  const heardFrom = new Set<string>();
  for (const item of items) {
    if (item.kind === "tool" && item.messageId) finished.get(item.messageId)?.tools.push(item);
    if (item.kind === "execution" && item.messageId)
      finished.get(item.messageId)?.commands.push(item);
    if (item.kind === "publication" && item.receipt.answer && finished.has(item.receipt.answer))
      pushed.set(item.receipt.answer, [...(pushed.get(item.receipt.answer) ?? []), item]);
    if (item.kind === "checklist") {
      const turn = finished.get(item.messageId);
      if (turn) turn.checklist = item;
    }
    if (item.kind === "agents" && item.messageId && finished.has(item.messageId)) {
      started.set(item.messageId, [...(started.get(item.messageId) ?? []), item]);
      for (const { agent } of item.agents) if (agent) startedBy.set(agent.taskId, item.messageId);
    }
    if (item.kind === "message") {
      const id = item.completion?.id ?? item.answer?.id;
      if (id) replied.add(id);
    }
    if (item.kind === "agentMessage") {
      const reply = startedBy.get(item.from.taskId);
      if (reply && !replied.has(reply)) heardFrom.add(reply);
    }
  }
  let workStart = 0;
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
  for (const [index, item] of items.entries()) {
    if (
      (item.kind === "tool" || item.kind === "execution") &&
      item.messageId &&
      finished.has(item.messageId)
    )
      continue;
    // What it said along the way is listed with the work, under the line that sums it up.
    if (item.kind === "message" && item.note && finished.has(item.note)) continue;
    if (item.kind === "publication" && item.receipt.answer) {
      // Its link belongs under the answer. Until then the push is one step of the work.
      if (finished.has(item.receipt.answer)) continue;
      if (live && index > lastTurnEnd) {
        agentStart ??= entries.length;
        continue;
      }
    }
    // Older publication turns included a model-written preview before the worker
    // started. Keep the tool calls, but let the actual receipt answer the request.
    if (item.kind === "publication") {
      const reply = entries.at(-1);
      const work = entries.at(-2);
      const request = entries.at(work?.kind === "chatWork" ? -3 : -2);
      if (
        reply?.kind === "message" &&
        reply.completion &&
        request?.kind === "user" &&
        publicationRequests.has(request.text)
      ) {
        entries.pop();
        if (work?.kind === "chatWork") {
          work.seconds += Math.max(
            0,
            Math.round((Date.parse(item.at) - Date.parse(item.startedAt)) / 1000),
          );
        }
      }
      entries.push(item);
      workStart = entries.length;
      agentStart = undefined;
      continue;
    }
    // Placed once the rest is in order. Until then it only says that the agent is at work.
    if (item.kind === "memory" || item.kind === "skill" || item.kind === "checklist") {
      if (index > lastOutcome) agentStart ??= entries.length;
      continue;
    }
    // The sub-agents a chat started stay in view. The work before them folds as it would
    // at anything else said, and the agent is still at work after them.
    if (item.kind === "agents") {
      // A finished reply lists the ones it started itself, between its work and its answer.
      // Not once one of them wrote back before that answer: the line that introduces a
      // sub-agent stays above what it sent, where it was started.
      if (item.messageId && started.has(item.messageId) && !heardFrom.has(item.messageId)) continue;
      const last = entries.at(-1);
      // Started in the same breath, they are one line.
      const card =
        last?.kind === "agents" && last.messageId === item.messageId
          ? { ...last, agents: [...last.agents, ...item.agents] }
          : undefined;
      if (index <= lastOutcome) {
        if (card) entries[entries.length - 1] = card;
        else {
          closeWork(item.at);
          entries.push(item);
        }
        workStart = entries.length;
        agentStart = undefined;
        continue;
      }
      agentStart ??= entries.length;
      if (card) entries[entries.length - 1] = card;
      else entries.push(item);
      continue;
    }
    const replyId = item.kind === "message" ? (item.completion?.id ?? item.answer?.id) : undefined;
    const done = replyId ? finished.get(replyId) : undefined;
    if (item.kind === "message" && replyId && done) {
      const { tools, commands, checklist } = done;
      const { completion } = item;
      const { seq, at } = completion ?? { seq: item.seq, at: item.answer!.at };
      const totalMs = completion?.totalMs;
      const citations = completion?.citations ?? [];
      const narration = completion
        ? completion.narration
        : item.text.slice(0, item.answer!.from).trim() || undefined;
      // The sub-agents this reply started stay in view, between its work and what it said,
      // unless they are already above something one of them sent.
      const cards = heardFrom.has(replyId) ? [] : (started.get(replyId) ?? []);
      // With nothing but sub-agents started, what it said first still belongs to the work.
      if (
        tools.length ||
        commands.length ||
        citations.length ||
        checklist ||
        (narration && started.has(replyId))
      ) {
        const began = [tools[0], commands[0], checklist].flatMap((first) =>
          first ? [Date.parse(first.at)] : [],
        );
        const elapsed =
          totalMs ?? Date.parse(at) - (began.length ? Math.min(...began) : Date.parse(item.at));
        entries.push({
          kind: "chatWork",
          seq,
          at,
          tools,
          commands,
          citations,
          narration,
          checklist,
          rows: workRows(items, replyId, narration),
          seconds: Math.max(1, Math.round(elapsed / 1000)),
        });
      }
      if (cards[0]) entries.push({ ...cards[0], agents: cards.flatMap((card) => card.agents) });
      entries.push(
        completion ? item : { ...item, text: item.text.slice(item.answer!.from).trimStart() },
        ...(pushed.get(replyId) ?? []),
      );
      agentStart = undefined;
      workStart = entries.length;
      continue;
    }
    if (
      index <= lastOutcome &&
      ((item.kind === "message" && item.conversation) ||
        item.kind === "outcome" ||
        item.kind === "user" ||
        item.kind === "agentMessage" ||
        item.kind === "answer" ||
        item.kind === "question" ||
        item.kind === "pr" ||
        item.kind === "branch")
    ) {
      closeWork(item.kind === "answer" ? (item.requestedAt ?? item.at) : item.at);
      // A turn that broke off or was stopped still shows how far it came.
      const left = item.kind === "outcome" && openChecklist(items.slice(0, index));
      if (left && !finished.has(left.messageId)) entries.push(left);
      entries.push(item);
      workStart = entries.length;
      agentStart = undefined;
      continue;
    }
    if (item.kind === "message" && item.answer && live && index > lastTurnEnd) {
      agentStart ??= entries.length;
      const text = item.text.slice(0, item.answer.from);
      if (text.trim()) entries.push({ ...item, text });
      continue;
    }
    const last = entries.at(-1);
    const base = { seq: item.seq, at: item.at };
    if (item.kind === "log" && item.timing) {
      agentStart = undefined;
      continue;
    }
    if (
      item.kind === "repo" ||
      (item.kind === "step" && SETUP_STEPS.has(item.step)) ||
      (last?.kind === "setup" && item.kind === "log")
    ) {
      agentStart = undefined;
      if (last?.kind === "setup") {
        last.items.push(item);
        if (item.kind === "step") last.step = item.step;
      } else {
        entries.push({
          ...base,
          kind: "setup",
          items: [item],
          step: item.kind === "step" ? item.step : "resolve",
        });
      }
      continue;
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
        continue;
      }
    }
    if (item.kind === "step") {
      const role = STEP_AGENT[item.step];
      agentStart = role ? entries.length : undefined;
      if (role) entries.push({ ...base, kind: "agent" });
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
  let liveFrom = agentStart ?? items.length;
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
  // The skills a reply used stand above the work it did by them.
  for (const notice of usedSkills(items)) {
    const { messageId, seq } = notice;
    const answered = messageId && finished.has(messageId);
    let index = entries.findIndex((entry) =>
      answered
        ? entry.kind === "message" && (entry.completion?.id ?? entry.answer?.id) === messageId
        : entry.seq > seq,
    );
    if (index < 0) index = entries.length;
    else if (answered)
      while (["agents", "chatWork"].includes(entries[index - 1]?.kind ?? "")) index--;
    entries.splice(index, 0, notice);
    if (index < liveFrom) liveFrom++;
  }
  // What a reply changed in memory stands between its work and what it says. Before there is
  // an answer it follows whatever came before it.
  let updating = false;
  for (const notice of memoryNotices(items, live ? lastOutcome : items.length)) {
    const { messageId, seq } = notice;
    const answered = messageId && finished.has(messageId);
    const at = entries.findIndex((entry) =>
      answered
        ? entry.kind === "message" && (entry.completion?.id ?? entry.answer?.id) === messageId
        : entry.seq > seq,
    );
    const index = at < 0 ? entries.length : at;
    entries.splice(index, 0, notice);
    if (index < liveFrom) liveFrom++;
    updating ||= !notice.update;
  }
  // What a turn wrote stays in view right after its work, above what the turn says of it.
  for (const written of writtenDocuments(items)) {
    const at = entries.findLastIndex((entry) => holds(entry, written.messageId));
    if (at < 0) continue;
    const { seq, at: time, documents } = written;
    entries.splice(at + 1, 0, { kind: "documents", seq, at: time, documents });
    if (at < liveFrom) liveFrom++;
  }
  const checklist = openChecklist(items);
  return {
    entries,
    thinking: thinking && !updating,
    liveFrom,
    /** The list of the turn that is still going, and what runs under it. */
    ...(checklist &&
      !finished.has(checklist.messageId) && {
        checklist,
        now: live ? takeRunning(entries, liveFrom) : undefined,
      }),
  };
}

/** The checklist of the last turn, unless another one has begun or ended since. */
const openChecklist = (items: readonly TimelineItem[]) =>
  items
    .slice(
      items.findLastIndex(
        (item) => item.kind === "outcome" || (item.kind === "user" && !item.steer),
      ) + 1,
    )
    .findLast((item): item is ChecklistItem => item.kind === "checklist");

/**
 * What is running right now, out of the run it belongs to. It is shown below the checklist, so
 * that the list and the line under it stay put while finished work adds up above them.
 */
function takeRunning(entries: ThreadEntry[], liveFrom: number): ThreadEntry | undefined {
  const index = entries.findLastIndex((entry) => entry.kind === "tools");
  const run = entries[index];
  if (index < liveFrom || run?.kind !== "tools") return undefined;
  const rows = run.rows ?? run.tools;
  const split = (running: boolean) => {
    let entry: ThreadEntry | undefined;
    for (const row of rows) if (!row.result === running) entry = gather(entry, row) ?? entry;
    return entry;
  };
  const now = split(true);
  if (!now) return undefined;
  const rest = split(false);
  entries.splice(index, 1, ...(rest ? [rest] : []));
  return now;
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

function action(tool: ToolItem) {
  switch (tool.name) {
    case "bash":
    case "shell":
    case "run_command":
      if (/^(rg|grep|git grep|find)\s/.test(tool.summary)) return "search";
      if (
        /^((npm|pnpm|yarn|bun) (run )?test|pytest|python3? -m pytest|go test|cargo test)\b/.test(
          tool.summary,
        )
      )
        return "test";
      if (/^git diff\b/.test(tool.summary)) return "diff";
      return "command";
    case "read_instructions":
    case "view_file":
    case "read_file":
    case "read_document":
    case "read":
      return "read";
    case "edit":
    case "edit_file":
    case "edit_document":
    case "replace_file_content":
    case "multi_replace_file_content":
      return "edit";
    case "write_file":
    case "write_document":
    case "write_to_file":
      return "write";
    case "grep_search":
    case "find_by_name":
      return "search";
    case "list_files":
    case "list_dir":
      return "list";
    default:
      return tool.name;
  }
}

/** The agent does what it proposed: while it does, once it is done, and when it could not. */
const CARRYING_OUT: Record<string, [string, string, string]> = {
  reply: ["Sending the reply", "Sent the reply", "Couldn’t send the reply"],
  jira: ["Changing Jira", "Changed Jira", "Couldn’t change Jira"],
  skill: ["Saving the skill", "Saved the skill", "Couldn’t save the skill"],
};

/** The same for a push, by what it does on the code host. */
const PUSHING: Record<string, [string, string, string]> = {
  commit: ["Pushing the commit", "Pushed the commit", "Couldn’t push the commit"],
  push: ["Pushing the branch", "Pushed the branch", "Couldn’t push the branch"],
  "pull-request": ["Creating the PR", "Created the PR", "Couldn’t create the PR"],
  "merge-request": ["Creating the MR", "Created the MR", "Couldn’t create the MR"],
};

/** The expanded rows keep the raw command, parameters and output. */
export function toolLabel(tools: ToolItem[], active: boolean): string {
  const groups = new Map<string, ToolItem[]>();
  for (const tool of tools) {
    const key = action(tool);
    const group = groups.get(key);
    if (group) group.push(tool);
    else groups.set(key, [tool]);
  }
  if (groups.size > 2 && !active) return `Used ${tools.length} tools`;
  const labels = [...groups].slice(0, 2).map(([kind, group]) => {
    if (kind === "web_fetch" && !active && group.length > 1) {
      const read = group.filter((page) => page.result && !page.result.failed).length;
      if (read < group.length) return `Read ${read} of ${group.length} web pages`;
    }
    // It failed only if no try worked.
    const told = group.find((tool) => !tool.result?.failed) ?? group[0]!;
    return actionLabel(kind, told, group.length, active);
  });
  const [first, second] = labels;
  if (!second) return first ?? "";
  const more = groups.size > 2 ? ` +${groups.size - 2} more` : "";
  return `${first} and ${second[0]!.toLowerCase()}${second.slice(1)}${more}`;
}

/**
 * Whether something went wrong that the agent cannot see to by itself, such as a failed box.
 * A command that exited with an error, timed out or is not installed is an answer to the agent.
 */
export function commandBroke({ result }: CommandItem): boolean {
  return !!result?.failure && !["start", "timeout"].includes(result.failure);
}

/** One line for a finished run of tool calls, edits and commands. */
export function workLabel(tools: ToolItem[], commands: CommandItem[]): string {
  const edited = new Set(commands.flatMap((command) => command.edits?.map((e) => e.path) ?? []));
  const ran = commands.filter((command) => !command.edits).length;
  const parts = [
    tools.length ? toolLabel(tools, false) : "",
    edited.size
      ? "Edited " + (edited.size === 1 ? [...edited][0]!.split("/").at(-1) : edited.size + " files")
      : "",
    ran ? "Ran " + (ran === 1 ? "a command" : ran + " commands") : "",
  ].filter(Boolean);
  const rest = parts.slice(1).map((part) => part[0]!.toLowerCase() + part.slice(1));
  return [parts[0], ...rest].join(", ").replace(/, ([^,]*)$/, " and $1");
}

function actionLabel(kind: string, first: ToolItem, count: number, active: boolean): string {
  switch (kind) {
    case "web_fetch":
      return active
        ? "Reading the web"
        : first.result?.failed
          ? "Couldn’t read the page"
          : count === 1
            ? "Read a web page"
            : "Read " + count + " web pages";
    case "jira_read":
      return active ? "Reading Jira" : first.result?.failed ? "Couldn’t read Jira" : "Read Jira";
    case "jira_propose":
      return active
        ? "Drafting a Jira change"
        : first.result?.failed
          ? "Couldn’t draft a Jira change"
          : "Drafted a Jira change";
    case "propose_reply":
      return active
        ? "Drafting a reply"
        : first.result?.failed
          ? "Couldn’t draft a reply"
          : "Drafted a reply";
    case "open_request":
      // The summary is the request, such as "pull request #42".
      return `${active ? "Checking" : first.result?.failed ? "Couldn’t check" : "Checked"} ${first.summary}`;
    case "propose_skill":
      return active
        ? "Drafting a skill"
        : first.result?.failed
          ? "Couldn’t draft a skill"
          : "Drafted a skill";
    case "carry_out": {
      // The summary says which kind of proposal it was.
      const [doing, done, failed] = CARRYING_OUT[first.summary] ?? CARRYING_OUT["reply"]!;
      return active ? doing : first.result?.failed ? failed : done;
    }
    case "offer_publication": {
      const [doing, done, failed] = PUSHING[first.summary] ?? PUSHING["commit"]!;
      return active ? doing : first.result?.failed ? failed : done;
    }
    case "read_skill":
      return active
        ? "Reading a skill"
        : first.result?.failed
          ? "Couldn’t read a skill"
          : count === 1
            ? "Read a skill"
            : "Read " + count + " skills";
    case "ask_codebase_analyst":
      if (active) return "Asking Codebase Analyst";
      return count === 1 && first.result?.failed
        ? "Couldn’t ask Codebase Analyst"
        : "Asked Codebase Analyst";
    case "message_agent": {
      // The service's own line for it is "Message" and the sub-agent's name.
      const name = count === 1 ? first.summary.replace(/^Message /, "") : "";
      const whom = name || (count === 1 ? "a sub-agent" : count + " sub-agents");
      if (active) return "Messaging " + whom;
      return first.result?.failed && count === 1 ? "Couldn’t message " + whom : "Messaged " + whom;
    }
    case "work_in_repository": {
      // The summary is the repository, by workspace and name.
      const name = count === 1 ? first.summary.split("/").slice(1).join("/") : "";
      const where = name || (count === 1 ? "another repository" : count + " repositories");
      if (active) return "Moving to " + where;
      return first.result?.failed && count === 1
        ? "Couldn’t move to " + where
        : "Moved to " + where;
    }
    case "message_parent":
      return active
        ? "Messaging the main chat"
        : first.result?.failed
          ? "Couldn’t message the main chat"
          : "Messaged the main chat";
    case "spawn_agent":
      return `${active ? "Starting" : "Started"} ${count === 1 ? "a sub-agent" : count + " sub-agents"}`;
    case "resolve_revision":
      return active ? "Checking revision" : "Checked revision";
    case "search_code":
    case "search_files":
    case "search":
      return active ? "Searching code" : "Searched code";
    case "test":
      return active ? "Running tests" : "Ran tests";
    case "diff":
      return active ? "Checking changes" : "Checked changes";
    case "command":
      return `${active ? "Running" : "Ran"} ${count === 1 ? "a command" : count + " commands"}`;
    case "list":
      return `${active ? "Listing" : "Listed"} ${count === 1 ? "a directory" : count + " directories"}`;
    case "read":
    case "edit":
    case "write": {
      const verb = {
        read: active ? "Reading" : "Read",
        edit: active ? "Editing" : "Edited",
        write: active ? "Writing" : "Wrote",
      }[kind];
      const file =
        !first.summary.startsWith("{") &&
        first.summary
          .split("/")
          .at(-1)
          ?.replace(/ \+\d+ −\d+$/, "");
      return `${verb} ${count > 1 ? count + " files" : file || "a file"}`;
    }
    default:
      return `${active ? "Using" : "Used"} ${kind.replaceAll("_", " ")}${count > 1 ? ` × ${count}` : ""}`;
  }
}
