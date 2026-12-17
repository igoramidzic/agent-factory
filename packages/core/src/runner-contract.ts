/**
 * What a runner and the service say to each other when the runner has no database
 * of its own to reach (AF_STORE_URL): every store call the worker and the pipeline
 * make, as one HTTP request to the service, which is the only one at the database.
 *
 * Both ends are this same code in the same image, so this is a private protocol,
 * not an API to build on. docs/runners.md says when it is used.
 */

import { z } from "zod";
import { EVENT_TYPES, TASK_PHASES, INPUT_KINDS } from "./domain";
import type { InputRequest, Task, TaskEvent } from "./domain";
import type { RunnerRegistry } from "./ports/runners";
import type { PipelineStore, TaskStore, UserMessage } from "./ports/store";

export const RUNNER_API_PATH = "/internal/runner";
/** Goes up when a change here would make an older runner or service misread the other. */
export const RUNNER_PROTOCOL = 1;
/** Who a runner's Google identity token is meant for. */
export const RUNNER_AUDIENCE = "agent-factory-runner";
/**
 * Where the runner's token goes. Not `Authorization`: Cloud Run reads Google's
 * tokens there itself, and may pass them on with the signature taken out.
 */
export const RUNNER_TOKEN_HEADER = "x-agent-factory-runner";
/** Per-execution credential, in addition to the job service account's Google ID token. */
export const RUNNER_GRANT_HEADER = "x-agent-factory-grant";
/** Bodies over this are sent compressed: Cloud Run takes no request over 32 MiB. */
export const RUNNER_GZIP_BYTES = 64 * 1024;

/** The part of the store a worker that runs tasks needs, and all that a runner has. */
export type RunnerStore = PipelineStore &
  Pick<
    TaskStore,
    | "claimNextTask"
    | "heartbeat"
    | "waitForCancel"
    | "holdsLease"
    | "recoverExpired"
    | "onTaskQueued"
  >;
/** The same, and where a runner says how it is doing. */
export type ReportingRunnerStore = RunnerStore & Pick<RunnerRegistry, "reportRunner">;

const opaque = z.unknown();
const text = z.string();
const seq = z.number().int();
const leaseMs = z.number().positive();

/**
 * The calls and their arguments. The task and the worker are not arguments: every
 * call carries them, and the service checks one against the other.
 */
export const RUNNER_CALLS = {
  claimNextTask: z.object({
    leaseMs,
    sessionHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
  heartbeat: z.object({ leaseMs }),
  waitForCancel: z.object({}),
  holdsLease: z.object({ taskId: text, workerId: text }),
  getTask: z.object({}),
  updateTask: z.object({
    patch: z.object({
      status: z.enum(["completed", "failed", "queued", "cancelled"]).optional(),
      phase: z.enum(TASK_PHASES).optional(),
      tlaId: text.nullable().optional(),
      repoId: text.nullable().optional(),
      title: text.optional(),
      state: opaque.optional(),
      result: opaque.optional(),
      error: text.nullable().optional(),
    }),
  }),
  appendEvent: z.object({
    type: z
      .enum(EVENT_TYPES)
      .exclude(["user.message", "task.created", "input.requested", "input.answered"]),
    payload: z.record(text, opaque),
  }),
  saveCheckpoint: z.object({ checkpoint: z.object({ baseSha: text, patch: text }) }),
  loadCheckpoint: z.object({}),
  requestInput: z.object({
    request: z.object({
      kind: z.enum(INPUT_KINDS),
      question: text,
      options: z.array(opaque),
      details: opaque.optional(),
    }),
  }),
  latestAnswer: z.object({ kind: z.enum(INPUT_KINDS) }),
  getRepo: z.object({ repoId: text }),
  getTla: z.object({ tlaId: text }),
  getUser: z.object({ userId: text }),
  listReposForUser: z.object({ userId: text }),
  listMessages: z.object({ afterSeq: seq }),
  requeueForMessages: z.object({ afterSeq: seq }),
  saveTranscript: z.object({
    role: z.enum(["author", "reviewer", "author.partial"]),
    messages: opaque.optional(),
  }),
  loadTranscript: z.object({ role: z.enum(["author", "reviewer", "author.partial"]) }),
  gitlabToken: z.object({}),
  reportRunner: z.object({
    id: text.min(1).max(300),
    startedAt: z.iso.datetime(),
    usage: z.object({
      cpus: z.number(),
      cpuPercent: z.number().nullable(),
      memUsedMb: z.number().int(),
      memLimitMb: z.number().int(),
    }),
    ended: z.boolean(),
  }),
} as const;

export type RunnerCall = keyof typeof RUNNER_CALLS;

export const runnerRequestSchema = z.object({
  call: z.enum(Object.keys(RUNNER_CALLS) as [RunnerCall, ...RunnerCall[]]),
  /** The same for every attempt at one call, so that a repeated one is done once. */
  requestId: z.string().min(8).max(100),
  workerId: z.string().min(1).max(300),
  /** The task the call is about. Null only for a claim, `holdsLease` and a report. */
  taskId: z.uuid().nullable(),
  args: z.unknown(),
});
export type RunnerRequest = z.infer<typeof runnerRequestSchema>;

export interface RunnerHello {
  protocol: number;
  assigned?: boolean;
  /** The migrations applied to the service's database. */
  migrations: string[];
}

// JSON has no dates. Only these fields are turned back, by name: a task's state, an
// event's payload and a transcript are somebody else's JSON and stay as they are.
const asDate = (value: Date): Date => new Date(value);
const asDateOrNull = (value: Date | null): Date | null => (value === null ? null : asDate(value));

export const reviveTask = (task: Task): Task => ({
  ...task,
  createdAt: asDate(task.createdAt),
  updatedAt: asDate(task.updatedAt),
  startedAt: asDateOrNull(task.startedAt),
  finishedAt: asDateOrNull(task.finishedAt),
});
export const reviveEvent = (event: TaskEvent): TaskEvent => ({
  ...event,
  createdAt: asDate(event.createdAt),
});
export const reviveInput = <T extends InputRequest>(input: T): T => ({
  ...input,
  createdAt: asDate(input.createdAt),
  answeredAt: asDateOrNull(input.answeredAt),
});
export const reviveMessage = (message: UserMessage): UserMessage => ({
  ...message,
  createdAt: asDate(message.createdAt),
});
