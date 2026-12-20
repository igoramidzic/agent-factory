/**
 * The store of a runner that cannot reach the database (AF_STORE_URL): every call
 * is a request to the service, which makes it on the real one. The service's end is
 * the API's runner-api.ts.
 */

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import {
  RUNNER_API_PATH,
  RUNNER_GZIP_BYTES,
  RUNNER_PROTOCOL,
  RUNNER_TOKEN_HEADER,
  StoreError,
  reviveEvent,
  reviveInput,
  reviveMessage,
  reviveTask,
  type Checkpoint,
  type Heartbeat,
  type InputAnswer,
  type InputKind,
  type InputRequest,
  type NewInputRequest,
  type Repo,
  type RunnerCall,
  type ExecutionStore,
  type BoxLimits,
  type WorkClaim,
  type PublicationUpdate,
  type ExecutionUpdate,
  type RunnerHello,
  type ReportingRunnerStore,
  type RunnerReport,
  type Task,
  type TaskEvent,
  type TaskEventType,
  type TaskPatch,
  type Tla,
  type TranscriptKey,
  type User,
  type UserMessage,
} from "@af/core";
import { checkWorkClaim } from "./workspaces";

const gzipped = promisify(gzip);

export interface RemoteStoreOptions {
  /** The service's address, with the path prefix it is reached under. */
  url: string;
  /** What the runner proves itself with. */
  token: () => Promise<string>;
  workerId: string;
  fetch?: typeof globalThis.fetch;
  /** Waits between attempts when the service cannot be reached; one more attempt than waits. */
  retryMs?: readonly number[];
  timeoutMs?: number;
}

/** The service's refusal, or no answer from it. `retry`: the same request may work later. */
class RemoteError extends Error {
  constructor(
    message: string,
    readonly retry: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RemoteError";
  }
}

const STORE_ERRORS: readonly string[] = ["not_found", "conflict", "invalid"];
const RETRY_STATUS: readonly number[] = [408, 429, 500, 502, 503, 504];

function causeOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}

export class RemoteStore implements ReportingRunnerStore {
  private readonly base: string;
  /** The task claimed last: what calls that name no task are about. */
  private current: string | null = null;

  constructor(private readonly options: RemoteStoreOptions) {
    this.base = `${options.url.replace(/\/+$/, "")}${RUNNER_API_PATH}`;
  }

  /** Whether the service is there, takes this runner and speaks its language. Its migrations. */
  async hello(): Promise<RunnerHello> {
    const hello = (await this.attempts(() => this.request("GET", "/hello"))) as RunnerHello;
    if (hello?.protocol !== RUNNER_PROTOCOL || !Array.isArray(hello.migrations)) {
      throw new Error(
        `The service at ${this.options.url} speaks version ${String(hello?.protocol)} of the runner protocol and this runner version ${RUNNER_PROTOCOL}. Deploy the same image to both.`,
      );
    }
    return hello;
  }

  /** The GitLab token of the person the task is for, kept and refreshed by the service. */
  gitlabToken(taskId: string): Promise<string | null> {
    return this.call("gitlabToken", taskId) as Promise<string | null>;
  }

  private async attempts<T>(attempt: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const waits = this.options.retryMs ?? [500, 1000, 2000, 4000, 8000, 15_000];
    for (let tried = 0; ; tried++) {
      try {
        return await attempt();
      } catch (error) {
        const wait = waits[tried];
        if (!(error instanceof RemoteError && error.retry) || wait === undefined) throw error;
        await sleep(wait, undefined, { signal });
      }
    }
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body?: string | Uint8Array<ArrayBuffer>,
    timeoutMs = this.options.timeoutMs ?? 60_000,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = `${this.base}${path}`;
    const token = await this.options.token();
    let response: Response;
    let text: string;
    try {
      response = await (this.options.fetch ?? globalThis.fetch)(url, {
        method,
        headers: {
          [RUNNER_TOKEN_HEADER]: token,
          ...(body !== undefined && { "content-type": "application/json" }),
          ...(typeof body === "object" && { "content-encoding": "gzip" }),
        },
        ...(body !== undefined && { body }),
        // A sign-in page or another address is not the service.
        redirect: "manual",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      throw new RemoteError(
        `Could not reach the service at ${url}: ${causeOf(error)}. Check AF_STORE_URL, that this network can reach it, and that NO_PROXY has its host if it is an internal one.`,
        true,
        { cause: error },
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    const isObject = typeof parsed === "object" && parsed !== null;
    if (response.ok && isObject) return parsed;

    const error = isObject
      ? (parsed as { error?: { code?: unknown; message?: unknown } }).error
      : undefined;
    const retry = RETRY_STATUS.includes(response.status);
    if (typeof error?.code !== "string" || typeof error.message !== "string") {
      throw new RemoteError(
        `${url} answered HTTP ${response.status}, but not as the service does: ${text.slice(0, 200).replace(/\s+/g, " ")}. Something else is at AF_STORE_URL, or stands in front of it.`,
        retry,
      );
    }
    if (path === "/call" && STORE_ERRORS.includes(error.code)) {
      throw new StoreError(error.code as StoreError["code"], error.message);
    }
    const hint =
      response.status === 404
        ? " The service has no runner API: set AF_RUNNER_API=true on it, and deploy it with this same image."
        : "";
    throw new RemoteError(
      `The service refused this runner: HTTP ${response.status} ${error.message}${hint}`,
      retry,
    );
  }

  private async call(
    call: RunnerCall,
    taskId: string | null,
    args: object = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    // The same id for every attempt: the service does a repeated call once.
    const json = JSON.stringify({
      call,
      requestId: randomUUID(),
      workerId: this.options.workerId,
      taskId,
      args,
    });
    const body =
      Buffer.byteLength(json) > RUNNER_GZIP_BYTES ? new Uint8Array(await gzipped(json)) : json;
    if (call === "waitForCancel") {
      const answer = await this.attempts(
        () => this.request("POST", "/call", body, 35_000, signal),
        signal,
      );
      return (answer as { result: boolean }).result;
    }
    const answer = (
      call === "heartbeat" || call === "reportRunner"
        ? // The next one is the retry; waiting here would only pile them up.
          await this.request("POST", "/call", body, 10_000)
        : await this.attempts(() => this.request("POST", "/call", body))
    ) as { result: unknown };
    return answer.result;
  }

  // ---- The queue ------------------------------------------------------------

  async claimWork(_worker: string, leaseMs: number, limits: BoxLimits) {
    const claim = (await this.call("claimWork", null, { leaseMs, limits })) as WorkClaim | null;
    if (claim) {
      checkWorkClaim(claim, limits);
      this.current = claim.id;
    }
    return claim;
  }
  executionUpdate(taskId: string, _worker: string, lease: string, update: ExecutionUpdate) {
    return this.call("executionUpdate", taskId, { lease, update }) as ReturnType<
      ExecutionStore["executionUpdate"]
    >;
  }
  publicationUpdate(taskId: string, _worker: string, lease: string, update: PublicationUpdate) {
    return this.call("publicationUpdate", taskId, { lease, update }) as Promise<boolean>;
  }
  executionToken(taskId: string, lease: string) {
    return this.call("executionToken", taskId, { lease }) as Promise<string | null>;
  }
  async claimNextTask(_workerId: string, leaseMs: number, warm?: boolean): Promise<Task | null> {
    const task = (await this.call("claimNextTask", null, { leaseMs, warm })) as Task | null;
    if (!task) return null;
    this.current = task.id;
    return reviveTask(task);
  }

  heartbeat(taskId: string, _workerId: string, leaseMs: number): Promise<Heartbeat> {
    return this.call("heartbeat", taskId, { leaseMs }) as Promise<Heartbeat>;
  }

  async waitForCancel(taskId: string, _workerId: string, signal: AbortSignal): Promise<boolean> {
    // One outstanding request per running task. The service checks the flag again
    // on every reconnect, including a cancel between two long polls.
    try {
      while (!signal.aborted) {
        if (await this.call("waitForCancel", taskId, {}, signal)) return true;
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    }
    return false;
  }

  pollWarmTask(
    taskId: string,
    _workerId: string,
    leaseMs: number,
    remainingMs: number,
    workspaceReady?: boolean,
    runnerId?: string,
  ) {
    return this.call("pollWarmTask", taskId, {
      leaseMs,
      remainingMs,
      workspaceReady,
      runnerId,
    }) as Promise<"idle" | "claimed" | "gone">;
  }

  holdsLease(taskId: string, workerId: string, includeWarm?: boolean): Promise<boolean> {
    return this.call("holdsLease", null, { taskId, workerId, includeWarm }) as Promise<boolean>;
  }

  /** The service's own worker does this. */
  recoverExpired(): Promise<number> {
    return Promise.resolve(0);
  }

  /** HTTP runners poll for follow-ups during their idle window. */
  onTaskQueued(): Promise<() => Promise<void>> {
    return Promise.resolve(() => Promise.resolve());
  }

  async reportRunner({ taskId, ...report }: RunnerReport): Promise<void> {
    await this.call("reportRunner", taskId, report);
  }

  // ---- The pipeline ---------------------------------------------------------

  async getTask(taskId: string): Promise<Task | null> {
    const task = (await this.call("getTask", taskId)) as Task | null;
    return task && reviveTask(task);
  }

  async updateTask(taskId: string, patch: TaskPatch): Promise<Task> {
    return reviveTask((await this.call("updateTask", taskId, { patch })) as Task);
  }

  async appendEvent(
    taskId: string,
    type: TaskEventType,
    payload: Record<string, unknown>,
  ): Promise<TaskEvent> {
    return reviveEvent((await this.call("appendEvent", taskId, { type, payload })) as TaskEvent);
  }

  async saveCheckpoint(taskId: string, checkpoint: Checkpoint): Promise<void> {
    await this.call("saveCheckpoint", taskId, { checkpoint });
  }

  loadCheckpoint(taskId: string): Promise<Checkpoint | null> {
    return this.call("loadCheckpoint", taskId) as Promise<Checkpoint | null>;
  }

  async requestInput(taskId: string, request: NewInputRequest): Promise<InputRequest> {
    return reviveInput((await this.call("requestInput", taskId, { request })) as InputRequest);
  }

  async latestAnswer(
    taskId: string,
    kind: InputKind,
  ): Promise<(InputRequest & { answer: InputAnswer }) | null> {
    const input = (await this.call("latestAnswer", taskId, { kind })) as
      (InputRequest & { answer: InputAnswer }) | null;
    return input && reviveInput(input);
  }

  getRepo(repoId: string): Promise<Repo | null> {
    return this.call("getRepo", this.current, { repoId }) as Promise<Repo | null>;
  }

  getTla(tlaId: string): Promise<Tla | null> {
    return this.call("getTla", this.current, { tlaId }) as Promise<Tla | null>;
  }

  getUser(userId: string): Promise<User | null> {
    return this.call("getUser", this.current, { userId }) as Promise<User | null>;
  }

  listReposForUser(userId: string): Promise<Repo[]> {
    return this.call("listReposForUser", this.current, { userId }) as Promise<Repo[]>;
  }

  async listMessages(taskId: string, afterSeq: number): Promise<UserMessage[]> {
    const messages = (await this.call("listMessages", taskId, { afterSeq })) as UserMessage[];
    return messages.map(reviveMessage);
  }

  requeueForMessages(taskId: string, afterSeq: number): Promise<boolean> {
    return this.call("requeueForMessages", taskId, { afterSeq }) as Promise<boolean>;
  }

  async saveTranscript(taskId: string, role: TranscriptKey, messages: unknown): Promise<void> {
    await this.call("saveTranscript", taskId, { role, messages });
  }

  loadTranscript(taskId: string, role: TranscriptKey): Promise<unknown> {
    return this.call("loadTranscript", taskId, { role });
  }
}
