/**
 * The service's end of a runner without a database (AF_RUNNER_API): each store call
 * the runner would make comes here as one request and is made on this process's
 * store. The contract is in @af/core/runner-contract; the other end is the worker's
 * remote-store.ts.
 *
 * A runner may touch only the task it claimed. Past the token check, every call
 * names the worker and the task, and is refused unless that worker was the last to
 * claim it.
 */

import { createHash } from "node:crypto";
import type { PgStore } from "@af/db";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import {
  RUNNER_API_PATH,
  RUNNER_CALLS,
  RUNNER_GZIP_BYTES,
  RUNNER_GRANT_HEADER,
  RUNNER_PROTOCOL,
  RUNNER_TOKEN_HEADER,
  StoreError,
  runnerRequestSchema,
  type Task,
  type PipelineStore,
  type NewInputRequest,
  type RunnerCall,
  type RunnerHello,
  type RunnerRegistry,
  type RunnerRequest,
  type TaskPatch,
  type TaskStore,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { HttpError } from "./errors";
import type { RunnerAuth } from "./runner-auth";

export interface RunnerApiOptions {
  auth: RunnerAuth;
  /** On Cloud SQL, only dispatcher-issued grants can claim work. */
  assigned?: { store: PgStore; leaseMs: number };
  /** The migrations applied to the database behind the store. */
  migrations: () => Promise<string[]>;
  /** The GitLab token of the person a task is for, refreshed if need be; null when there is none. */
  gitlabToken?: (userId: string) => Promise<string | null>;
}

const gzipped = promisify(gzip);
const gunzipped = promisify(gunzip);
const MAX_SENT_BYTES = 64 * 1024 * 1024;
const MAX_BODY_BYTES = 128 * 1024 * 1024;

/** Answers kept per worker, for a call it repeats because the answer got lost. */
const ANSWERS_KEPT = 50;
const WORKERS_KEPT = 100;
const OWNERS_KEPT = 5000;

/** Calls that must not happen twice when they are sent twice. The rest only read, or overwrite. */
const ONCE: ReadonlySet<RunnerCall> = new Set([
  "claimNextTask",
  "updateTask",
  "appendEvent",
  "requestInput",
  "requeueForMessages",
]);

/** Puts a value last, and drops the first ones beyond `keep`. */
function remember<K, V>(map: Map<K, V>, key: K, value: V, keep: number): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= keep) break;
    map.delete(oldest);
  }
}

type Args<C extends RunnerCall> = z.infer<(typeof RUNNER_CALLS)[C]>;

export function createRunnerCalls(
  store: TaskStore & Pick<RunnerRegistry, "reportRunner">,
  options: RunnerApiOptions,
) {
  const assigned = options.assigned;
  // Legacy shared-queue runners only. Assigned runners use PostgreSQL for both
  // ownership and retry receipts, so neither map is trusted by Cloud SQL.
  const owners = new Map<string, string>();
  const answers = new Map<string, Map<string, Promise<unknown>>>();

  async function owned(taskId: string | null, workerId: string) {
    if (!taskId) throw new HttpError(400, "invalid_request", "This call needs a task.");
    const owner = owners.get(taskId);
    const task = await store.getTask(taskId);
    const active = task && (await store.holdsLease(taskId, workerId));
    const finishing =
      task && owner === workerId && ["completed", "failed", "cancelled"].includes(task.status);
    if (!task || (!active && !finishing)) {
      throw new StoreError(
        "conflict",
        `This runner does not hold task ${taskId}: another one took it over, or the service restarted and lost it.`,
      );
    }
    return task;
  }

  async function run(
    { call, requestId, workerId, taskId, args: raw }: RunnerRequest,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const parsed = RUNNER_CALLS[call].safeParse(raw ?? {});
    if (!parsed.success) {
      throw new HttpError(400, "invalid_request", `${call}: ${parsed.error.message}`);
    }
    const as = <C extends RunnerCall>(_call: C) => parsed.data as Args<C>;

    // The calls that are not about a task the worker already holds.
    if (call === "claimNextTask") {
      if (assigned) {
        const { sessionHash } = as(call);
        if (!sessionHash || sessionHash === workerId)
          throw new HttpError(400, "invalid_request", "A fresh runner session is required.");
        return assigned.store.claimAssignedTask(workerId, sessionHash, requestId, assigned.leaseMs);
      }
      const task = await store.claimNextTask(workerId, as(call).leaseMs);
      if (task) remember(owners, task.id, workerId, OWNERS_KEPT);
      return task;
    }
    if (call === "holdsLease") {
      return store.holdsLease(as(call).taskId, assigned ? workerId : as(call).workerId);
    }
    if (call === "heartbeat") {
      if (!taskId) throw new HttpError(400, "invalid_request", "This call needs a task.");
      const beat = await store.heartbeat(taskId, workerId, assigned?.leaseMs ?? as(call).leaseMs);
      return beat.owned ? beat : { owned: false, cancelRequested: false };
    }
    if (call === "reportRunner") {
      const { startedAt, ...report } = as(call);
      if (assigned)
        return assigned.store.reportAssignedRunner(workerId, {
          ...report,
          startedAt: new Date(startedAt),
          taskId,
        });
      const mine = taskId !== null && (await owned(taskId, workerId).catch(() => null)) !== null;
      return store.reportRunner({
        ...report,
        startedAt: new Date(startedAt),
        taskId: mine ? taskId : null,
      });
    }
    if (!taskId) throw new HttpError(400, "invalid_request", "This call needs a task.");
    if (call === "waitForCancel") {
      if (!assigned) await owned(taskId, workerId);
      return store.waitForCancel(
        taskId,
        workerId,
        AbortSignal.any([AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]),
      );
    }
    if (call === "gitlabToken") {
      // OAuth refresh can involve another service. Never pin a connection while waiting.
      const requesterId = assigned
        ? ((await assigned.store.withRunnerTask(
            workerId,
            taskId,
            call,
            requestId,
            async (_, task) => task.requesterId,
          )) as string)
        : (await owned(taskId, workerId)).requesterId;
      const token = await options.gitlabToken?.(requesterId);
      if (assigned && !(await store.holdsLease(taskId, workerId))) {
        throw new StoreError("conflict", "This runner no longer holds the task.");
      }
      return token ?? null;
    }

    const perform = async (
      db: PipelineStore,
      task: Pick<Task, "requesterId" | "repoId" | "tlaId" | "status">,
    ) => {
      const requester = (userId: string): string => {
        if (userId === task.requesterId) return userId;
        throw new HttpError(403, "forbidden", "A runner may ask only about its task's requester.");
      };
      // Legacy tasks with no selection need the requester's choices for resolution.
      const choices = async () =>
        (await db.listReposForUser(task.requesterId)).filter(
          (repo) => !task.repoId || repo.id === task.repoId,
        );
      switch (call) {
        case "getTask":
          return db.getTask(taskId);
        case "updateTask": {
          const patch = as(call).patch as TaskPatch;
          if (patch.repoId !== undefined || patch.tlaId !== undefined) {
            const allowed = (await choices()).some(
              (repo) => repo.id === patch.repoId && repo.tlaId === patch.tlaId,
            );
            if (!allowed) throw new HttpError(403, "forbidden", "Invalid repository selection.");
          }
          return db.updateTask(taskId, patch);
        }
        case "appendEvent": {
          const { type, payload } = as(call);
          if (
            assigned &&
            (task.status === "running"
              ? ["task.completed", "task.failed", "task.cancelled"].includes(type)
              : type !== "task." + task.status)
          ) {
            throw new HttpError(403, "forbidden", "Event does not match the task status.");
          }
          return db.appendEvent(taskId, type, payload);
        }
        case "saveCheckpoint":
          return db.saveCheckpoint(taskId, as(call).checkpoint);
        case "loadCheckpoint":
          return db.loadCheckpoint(taskId);
        case "requestInput":
          return db.requestInput(taskId, as(call).request as NewInputRequest);
        case "latestAnswer":
          return db.latestAnswer(taskId, as(call).kind);
        case "getRepo":
          return (await choices()).find((repo) => repo.id === as(call).repoId) ?? null;
        case "getTla":
          return (await choices()).some((repo) => repo.tlaId === as(call).tlaId)
            ? db.getTla(as(call).tlaId)
            : null;
        case "getUser":
          return db.getUser(requester(as(call).userId));
        case "listReposForUser":
          requester(as(call).userId);
          return choices();
        case "listMessages":
          return db.listMessages(taskId, as(call).afterSeq);
        case "requeueForMessages":
          return db.requeueForMessages(taskId, as(call).afterSeq);
        case "saveTranscript":
          return db.saveTranscript(taskId, as(call).role, as(call).messages ?? null);
        case "loadTranscript":
          return db.loadTranscript(taskId, as(call).role);
      }
    };
    if (assigned) return assigned.store.withRunnerTask(workerId, taskId, call, requestId, perform);
    return perform(store, await owned(taskId, workerId));
  }

  /** Runs a call, or gives the answer again to one that was already run. */
  return (request: RunnerRequest, signal?: AbortSignal): Promise<unknown> => {
    if (assigned || !ONCE.has(request.call)) return run(request, signal);
    const known = answers.get(request.workerId) ?? new Map<string, Promise<unknown>>();
    remember(answers, request.workerId, known, WORKERS_KEPT);
    const before = known.get(request.requestId);
    if (before) return before;
    const answer = run(request);
    remember(known, request.requestId, answer, ANSWERS_KEPT);
    answer.catch((error: unknown) => {
      // A refusal is an answer. Anything else (the database was away) may be tried again.
      if (!(error instanceof StoreError)) known.delete(request.requestId);
    });
    return answer;
  };
}

export async function registerRunnerApi(
  app: FastifyInstance,
  store: TaskStore & Pick<RunnerRegistry, "reportRunner">,
  options: RunnerApiOptions,
): Promise<void> {
  const answer = createRunnerCalls(store, options);
  await app.register(
    async (api) => {
      api.addHook("onRequest", async (request) => {
        const token = request.headers[RUNNER_TOKEN_HEADER];
        await options.auth.check(typeof token === "string" ? token : undefined);
      });
      // Checkpoints and transcripts are large, so bodies may come compressed.
      api.removeContentTypeParser("application/json");
      api.addContentTypeParser(
        "application/json",
        { parseAs: "buffer", bodyLimit: MAX_SENT_BYTES },
        async (request: { headers: Record<string, unknown> }, body: Buffer) => {
          try {
            const plain =
              request.headers["content-encoding"] === "gzip"
                ? await gunzipped(body, { maxOutputLength: MAX_BODY_BYTES })
                : body;
            return JSON.parse(plain.toString("utf8")) as unknown;
          } catch (error) {
            throw new HttpError(
              400,
              "invalid_request",
              `Unreadable body: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        },
      );

      api.get("/hello", async (): Promise<RunnerHello> => {
        return {
          protocol: RUNNER_PROTOCOL,
          migrations: await options.migrations(),
          ...(options.assigned && { assigned: true }),
        };
      });

      api.post("/call", async (request, reply) => {
        const parsed = runnerRequestSchema.safeParse(request.body);
        if (!parsed.success) {
          throw new HttpError(400, "invalid_request", parsed.error.message);
        }
        if (options.assigned) {
          // Ignore the caller's worker label. A shared Google identity alone must
          // not let one execution impersonate another, even across API restarts.
          const grant = request.headers[RUNNER_GRANT_HEADER];
          if (typeof grant !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(grant)) {
            throw new HttpError(403, "forbidden", "Missing runner assignment.");
          }
          parsed.data.workerId = createHash("sha256").update(grant).digest("hex");
        }
        let signal: AbortSignal | undefined;
        if (parsed.data.call === "waitForCancel") {
          const disconnected = new AbortController();
          reply.raw.once("close", () => disconnected.abort());
          signal = disconnected.signal;
        }
        const body = Buffer.from(
          JSON.stringify({ result: (await answer(parsed.data, signal)) ?? null }),
        );
        void reply.header("content-type", "application/json; charset=utf-8");
        if (body.length <= RUNNER_GZIP_BYTES) return reply.send(body);
        return reply.header("content-encoding", "gzip").send(await gzipped(body));
      });
    },
    // One request per event of a task would drown the log.
    { prefix: RUNNER_API_PATH, logLevel: "warn" },
  );
}
