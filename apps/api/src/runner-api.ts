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

import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import {
  RUNNER_API_PATH,
  RUNNER_CALLS,
  RUNNER_GZIP_BYTES,
  RUNNER_PROTOCOL,
  RUNNER_TOKEN_HEADER,
  managedWorkspaceRoute,
  supportsWorkspaceRoute,
  StoreError,
  runnerRequestSchema,
  type InputKind,
  type NewInputRequest,
  type RunnerCall,
  type ExecutionStore,
  type BoxLimits,
  type RunnerHello,
  type RunnerRegistry,
  type RunnerRequest,
  type TaskEventType,
  type TaskPatch,
  type TaskStore,
  type TranscriptKey,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { HttpError } from "./errors";
import type { RunnerAuth } from "./runner-auth";

export interface RunnerApiOptions {
  auth: RunnerAuth;
  executionLimits?: BoxLimits;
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
  "claimWork",
  "executionUpdate",
  "pollWarmTask",
  "updateTask",
  "appendEvent",
  "requestInput",
  "requeueForMessages",
]);

interface Owner {
  workerId: string;
  requesterId: string;
}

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
  store: TaskStore & Partial<ExecutionStore> & Pick<RunnerRegistry, "reportRunner">,
  options: RunnerApiOptions,
) {
  /** Who claimed each task last. A task that is done stays its worker's: it still writes to it. */
  const owners = new Map<string, Owner>();
  const answers = new Map<string, Map<string, Promise<unknown>>>();

  async function owned(taskId: string | null, workerId: string) {
    if (!taskId) throw new HttpError(400, "invalid_request", "This call needs a task.");
    let owner = owners.get(taskId);
    if (owner?.workerId !== workerId && (await store.holdsLease(taskId, workerId))) {
      // Claimed before this process started.
      const task = await store.getTask(taskId);
      if (task && task.options.workflow !== "conversation") {
        owner = { workerId, requesterId: task.requesterId };
        remember(owners, taskId, owner, OWNERS_KEPT);
      }
    }
    if (owner?.workerId !== workerId) {
      throw new StoreError(
        "conflict",
        `This runner does not hold task ${taskId}: another one took it over, or the service restarted and lost it.`,
      );
    }
    return { taskId, requesterId: owner.requesterId };
  }

  async function run(
    { call, workerId, taskId, args: raw }: RunnerRequest,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const parsed = RUNNER_CALLS[call].safeParse(raw ?? {});
    if (!parsed.success) {
      throw new HttpError(400, "invalid_request", `${call}: ${parsed.error.message}`);
    }
    const as = <C extends RunnerCall>(_call: C) => parsed.data as Args<C>;

    // The calls that are not about a task the worker already holds.
    if (call === "claimWork") {
      if (!options.executionLimits || !store.claimWork)
        throw new HttpError(403, "forbidden", "Execution disabled.");
      if (!!options.executionLimits.gitlabDraftsOnly !== !!as(call).limits.gitlabDraftsOnly)
        throw new HttpError(409, "conflict", "Runner and service draft modes differ.");
      if (
        JSON.stringify(options.executionLimits.devProcessRepos) !==
        JSON.stringify(as(call).limits.devProcessRepos)
      )
        throw new HttpError(409, "conflict", "Runner and service dev command projects differ.");
      const claim = await store.claimWork(workerId, as(call).leaseMs, {
        ...options.executionLimits,
        workspaceRoutes: (as(call).limits.workspaceRoutes ?? [managedWorkspaceRoute]).filter(
          (route) => supportsWorkspaceRoute(options.executionLimits?.workspaceRoutes, route),
        ),
        environments: as(call).limits.environments === true,
        publicationRecovery:
          options.executionLimits.drafts === true && as(call).limits.publicationRecovery === true,
        publication:
          options.executionLimits.publication === true && as(call).limits.publication === true,
        drafts: options.executionLimits.drafts === true && as(call).limits.drafts === true,
      });
      if (claim && !claim.execution && !claim.publication) await owned(claim.id, workerId);
      return claim;
    }
    if (call === "publicationUpdate") {
      if (!taskId || !store.publicationUpdate)
        throw new HttpError(400, "invalid_request", "Missing publication.");
      const { lease, update } = as(call);
      if (!options.executionLimits?.publication && ["pushing", "creating"].includes(update.phase))
        return false;
      return store.publicationUpdate(taskId, workerId, lease, update);
    }
    if (call === "executionUpdate" || call === "executionToken") {
      if (!taskId || !store.executionUpdate || !store.executionRequester)
        throw new HttpError(400, "invalid_request", "Missing execution.");
      if (call === "executionUpdate")
        return store.executionUpdate(taskId, workerId, as(call).lease, as(call).update);
      const user = await store.executionRequester(taskId, workerId, as(call).lease);
      if (!user) throw new HttpError(403, "forbidden", "Execution lease required.");
      return (await options.gitlabToken?.(user)) ?? null;
    }
    if (call === "claimNextTask") {
      const task = await store.claimNextTask(workerId, as(call).leaseMs, as(call).warm);
      if (task) {
        remember(owners, task.id, { workerId, requesterId: task.requesterId }, OWNERS_KEPT);
      }
      return task;
    }
    if (call === "holdsLease")
      return store.holdsLease(as(call).taskId, as(call).workerId, as(call).includeWarm);
    if (call === "heartbeat") {
      if (!taskId) throw new HttpError(400, "invalid_request", "This call needs a task.");
      // Says itself whether the worker still has the task.
      return store.heartbeat(taskId, workerId, as(call).leaseMs);
    }
    if (call === "reportRunner") {
      const { startedAt, ...report } = as(call);
      // About a task it no longer has, the rest of the report is still good.
      const mine = taskId !== null && (await owned(taskId, workerId).catch(() => null)) !== null;
      return store.reportRunner({
        ...report,
        startedAt: new Date(startedAt),
        taskId: mine ? taskId : null,
      });
    }

    const own = await owned(taskId, workerId);
    const requester = (userId: string): string => {
      if (userId === own.requesterId) return userId;
      throw new HttpError(403, "forbidden", "A runner may ask only about its task's requester.");
    };
    switch (call) {
      case "pollWarmTask":
        return store.pollWarmTask(
          own.taskId,
          workerId,
          as(call).leaseMs,
          as(call).remainingMs,
          as(call).workspaceReady,
          as(call).runnerId,
        );
      case "waitForCancel":
        return store.waitForCancel(
          own.taskId,
          workerId,
          AbortSignal.any([AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]),
        );
      case "getTask":
        return store.getTask(own.taskId);
      case "updateTask":
        return store.updateTask(own.taskId, as(call).patch as TaskPatch);
      case "appendEvent":
        return store.appendEvent(own.taskId, as(call).type as TaskEventType, as(call).payload);
      case "saveCheckpoint":
        return store.saveCheckpoint(own.taskId, as(call).checkpoint);
      case "loadCheckpoint":
        return store.loadCheckpoint(own.taskId);
      case "requestInput":
        return store.requestInput(own.taskId, as(call).request as NewInputRequest);
      case "latestAnswer":
        return store.latestAnswer(own.taskId, as(call).kind as InputKind);
      case "getRepo":
        return store.getRepo(as(call).repoId);
      case "getTla":
        return store.getTla(as(call).tlaId);
      case "getUser":
        return store.getUser(requester(as(call).userId));
      case "listReposForUser":
        return store.listReposForUser(requester(as(call).userId));
      case "listMessages":
        return store.listMessages(own.taskId, as(call).afterSeq);
      case "requeueForMessages":
        return store.requeueForMessages(own.taskId, as(call).afterSeq);
      case "saveTranscript":
        return store.saveTranscript(
          own.taskId,
          as(call).role as TranscriptKey,
          as(call).messages ?? null,
        );
      case "loadTranscript":
        return store.loadTranscript(own.taskId, as(call).role as TranscriptKey);
      case "gitlabToken":
        return (await options.gitlabToken?.(own.requesterId)) ?? null;
    }
  }

  /** Runs a call, or gives the answer again to one that was already run. */
  return (request: RunnerRequest, signal?: AbortSignal): Promise<unknown> => {
    if (!ONCE.has(request.call)) return run(request, signal);
    const known = answers.get(request.workerId) ?? new Map<string, Promise<unknown>>();
    remember(answers, request.workerId, known, WORKERS_KEPT);
    const key = JSON.stringify([request.call, request.taskId, request.requestId]);
    const before = known.get(key);
    if (before) return before;
    const answer = run(request);
    remember(known, key, answer, ANSWERS_KEPT);
    answer.catch((error: unknown) => {
      // A refusal is an answer. Anything else (the database was away) may be tried again.
      if (!(error instanceof StoreError)) known.delete(key);
    });
    return answer;
  };
}

export async function registerRunnerApi(
  app: FastifyInstance,
  store: TaskStore & Partial<ExecutionStore> & Pick<RunnerRegistry, "reportRunner">,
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
        return { protocol: RUNNER_PROTOCOL, migrations: await options.migrations() };
      });

      api.post("/call", async (request, reply) => {
        const parsed = runnerRequestSchema.safeParse(request.body);
        if (!parsed.success) {
          throw new HttpError(400, "invalid_request", parsed.error.message);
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
