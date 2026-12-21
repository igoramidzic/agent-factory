import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import process from "node:process";
import {
  privateIsolation,
  RUNNER_AUDIENCE,
  jiraPersonalGitLab,
  WarmWorkspace,
  createMachineMonitor,
  createSecretBox,
  errorMessage,
  loadDotEnv,
  loadEnv,
  runTask,
  type PipelineDeps,
  type ReportingRunnerStore,
  type ScmRegistry,
} from "@af/core";
import {
  PgStore,
  compareMigrations,
  compareSchema,
  createPool,
  gcpIdentityToken,
  poolOptions,
  resolveSecretKey,
  type SchemaDifference,
} from "@af/db";
import { currentGitLabToken } from "@af/scm-gitlab";
import pino from "pino";
import { Dispatcher } from "./dispatcher";
import { createModelRegistry } from "@af/models";
import { createSandboxProvider, createScmRegistry, pipelineConfig } from "./providers";
import { RemoteStore } from "./remote-store";
import { startReporter } from "./reporter";
import { createRunnerLauncher } from "./runners";
import { abandonedWhenUnleased, labelledByWorker } from "./sandboxes";
import { executionWorker } from "./execution";
import { discoverLocalImages } from "./environment-image";
import { Worker } from "./worker";

loadDotEnv();
const env = loadEnv();
const log = pino({ level: env.LOG_LEVEL });
const workerId = `${hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`;

// A runner is one machine for one task at a time, whatever the service it was
// started by is set to.
const once = env.AF_WORKER_MODE === "once";

/** The database, for every worker but a runner that asks the service instead. */
function openDatabase() {
  const pool = createPool(env.DATABASE_URL, poolOptions(env));
  const store = new PgStore(pool);
  return {
    pool,
    store,
    close: async () => {
      await store.close();
      await pool.end();
    },
  };
}
const remote =
  once && env.AF_STORE_URL
    ? new RemoteStore({
        url: env.AF_STORE_URL,
        workerId,
        token: env.AF_RUNNER_TOKEN
          ? () => Promise.resolve(env.AF_RUNNER_TOKEN ?? "")
          : gcpIdentityToken(RUNNER_AUDIENCE),
      })
    : undefined;
const database = remote ? undefined : openDatabase();
const store: ReportingRunnerStore = remote ?? database!.store;

// A dispatcher runs no task: it starts a runner for each one and needs none of
// what a task needs (sandboxes, models, the code host).
if (database && env.AF_WORKER_MODE === "dispatch") {
  const dispatcher = new Dispatcher({
    store: database.store,
    launch: createRunnerLauncher(env, (line) => log.info({}, line)),
    maxRunners: env.AF_RUNNER_MAX,
    perUser:
      env.AF_CONVERSATION_EXECUTION || env.AF_GITLAB_DRAFTS_ONLY
        ? env.AF_USER_MAX_ACTIVE_TASKS
        : undefined,
    maxWarm: env.AF_RUNNER_MAX_WARM,
    maxAttempts: env.AF_WORKER_MAX_ATTEMPTS,
    startGraceMs: env.AF_RUNNER_START_SECONDS * 1000,
    log,
  });
  await dispatcher.start();
  log.info(
    {
      workerId,
      mode: "dispatch",
      runner: env.AF_RUNNER,
      ...(env.AF_RUNNER === "cloud-run-job" && { job: env.AF_RUNNER_CLOUD_RUN_JOB }),
      maxRunners: env.AF_RUNNER_MAX,
    },
    "worker started",
  );
  let ending = false;
  const end = async (signal: string) => {
    if (ending) return;
    ending = true;
    log.info({ signal }, "shutting down");
    setTimeout(() => process.exit(1), 20_000).unref();
    try {
      await dispatcher.stop();
      await database.close();
    } catch (error) {
      log.error({ error: errorMessage(error) }, "shutdown failed");
    }
    log.info({}, "worker stopped");
    process.exit(0);
  };
  process.on("SIGINT", () => void end("SIGINT"));
  process.on("SIGTERM", () => void end("SIGTERM"));
  // Nothing below this line runs in a dispatcher.
  await new Promise<never>(() => undefined);
}

// A runner's image is deployed apart from the service's, and the service owns the
// schema. Newer code than the database would fail in the middle of a task: leave
// before taking one. Older code is let through, as it is when the service itself
// is taken back to an earlier version, and says so.
if (once) {
  let difference: SchemaDifference;
  try {
    difference = remote
      ? await compareMigrations((await remote.hello()).migrations)
      : await compareSchema(database!.pool);
  } catch (error) {
    log.error(
      { error: errorMessage(error) },
      remote
        ? "the service cannot be used; no task taken"
        : "the database cannot be used; no task taken",
    );
    await database?.close();
    process.exit(1);
  }
  const { missing, unknown } = difference;
  if (remote) log.info({ url: env.AF_STORE_URL }, "using the service instead of a database");
  if (missing.length > 0) {
    log.error(
      { missing },
      "the database lacks migrations this runner needs; no task taken. The service applies them when it starts: deploy the service with this same image first, and check that both use the same database and schema",
    );
    await database?.close();
    process.exit(1);
  }
  if (unknown.length > 0) {
    log.warn(
      { unknown },
      "this runner's image is older than the database; deploy the service's image to the runner job too",
    );
  }
}

discoverLocalImages(env);
const concurrency = once ? 1 : env.AF_WORKER_CONCURRENCY;
const sandboxes = labelledByWorker(createSandboxProvider(env), workerId);
if (env.AF_SANDBOX_PROVIDER === "process") {
  log.warn(
    "Task commands share the worker identity. Use isolated containers for untrusted repositories.",
  );
}
const models = createModelRegistry(env);
for (const name of new Set([env.AF_AUTHOR_MODEL, env.AF_REVIEWER_MODEL])) {
  models.languageModel(name);
}

const warmWorkspace =
  once &&
  !env.AF_GITLAB_DRAFTS_ONLY &&
  !env.AF_DEV_PROCESS_COMMAND_REPOS &&
  sandboxes.id === "process" &&
  env.AF_RUNNER_IDLE_SECONDS > 0
    ? new WarmWorkspace()
    : undefined;
const deps: PipelineDeps = {
  ...(warmWorkspace && { warmWorkspace }),
  store,
  scm: createScmRegistry(env),
  models,
  sandboxes,
  config: pipelineConfig(env),
};

/**
 * With GitLab sign-in, a task runs with its requester's own GitLab token: the
 * factory has none. A token from GitLab's OAuth sign-in lasts two hours, so it is
 * refreshed when a task starts unless it has most of that left. One registry per
 * person, so repository mirrors and API clients are reused from task to task, and
 * replaced when their token changes.
 */
const personal = new Map<string, { token: string | null; scm: ScmRegistry }>();
const gitlabOAuth = env.AF_GITLAB_OAUTH_CLIENT_ID
  ? { url: env.AF_SCM_GITLAB_URL, clientId: env.AF_GITLAB_OAUTH_CLIENT_ID }
  : undefined;
async function depsFor(taskId: string): Promise<PipelineDeps> {
  if (!env.AF_GITLAB_SIGNIN || env.GITLAB_TOKEN) return deps;
  const task = await store.getTask(taskId);
  let token: string | null = null;
  if (task && remote) {
    token = await remote.gitlabToken(taskId);
  } else if (task && database) {
    const { key } = await resolveSecretKey(database.pool, env.AF_SECRET_KEY);
    token = await currentGitLabToken({
      store: database.store,
      secrets: createSecretBox(key),
      userId: task.requesterId,
      oauth: gitlabOAuth,
      minValidMs: 100 * 60_000,
      onRefreshError: (error) =>
        log.warn({ taskId, err: error }, "could not refresh the requester's GitLab token"),
    });
  }
  const cacheKey = task?.requesterId ?? "none";
  let entry = personal.get(cacheKey);
  if (!entry || entry.token !== token) {
    entry = {
      token,
      scm: createScmRegistry(env, {
        ...(token && { gitlabToken: token }),
        gitlabMissing: gitlabOAuth
          ? "The person who asked for this task is no longer signed in to GitLab here. They sign in with GitLab again, then retry the task."
          : "The person who asked for this task has no GitLab token stored here. They sign in again with a GitLab access token (api scope), then retry the task.",
      }),
    };
    personal.set(cacheKey, entry);
  }
  return { ...deps, scm: entry.scm, personalGitLab: !!token && jiraPersonalGitLab(env) };
}

if (env.AF_DEV_PROCESS_COMMAND_REPOS)
  log.warn(
    "DEV ONLY: trusted GitLab commands share the Cloud Run job identity, filesystem and network. Use an isolated sandbox in production.",
  );
if (
  env.AF_CONVERSATION_EXECUTION &&
  !privateIsolation(sandboxes) &&
  !env.AF_DEV_PROCESS_COMMAND_REPOS
)
  throw new Error(
    "Private execution needs an isolated Docker, Podman or Cloud Run sandbox runner.",
  );
const runnerId = env.AF_RUNNER_ID ?? env.CLOUD_RUN_EXECUTION ?? workerId;
if (env.AF_GITLAB_DRAFTS_ONLY && !once)
  throw new Error("GitLab draft jobs require AF_WORKER_MODE=once.");
const execution =
  env.AF_CONVERSATION_EXECUTION || env.AF_GITLAB_DRAFTS_ONLY
    ? executionWorker(
        env,
        store,
        workerId,
        sandboxes,
        async (claim) => {
          if (remote) return remote.executionToken(claim.taskId, claim.lease);
          const { key } = await resolveSecretKey(database!.pool, env.AF_SECRET_KEY);
          return currentGitLabToken({
            store: database!.store,
            secrets: createSecretBox(key),
            userId: claim.requesterId,
          });
        },
        models,
      )
    : undefined;
const worker = new Worker({
  execution,
  runnerId,
  store,
  run: async (taskId, signal) => runTask(await depsFor(taskId), taskId, { signal }),
  workerId,
  concurrency,
  leaseMs: env.AF_WORKER_LEASE_SECONDS * 1000,
  maxAttempts: env.AF_WORKER_MAX_ATTEMPTS,
  log,
  ...(warmWorkspace && {
    idleMs: env.AF_RUNNER_IDLE_SECONDS * 1000,
    pollMs: 1000,
    workspaceReady: () => warmWorkspace.ready,
  }),
  ...(once && { onIdle: () => void shutdown("queue empty") }),
});

// Sandboxes of workers that are gone (any worker, this one's predecessors
// included) go once their task has no lease or warm reservation.
const abandoned = abandonedWhenUnleased(store, 2 * 60_000);
const sweep = async () => {
  try {
    const removed = await sandboxes.cleanup(env.AF_SANDBOX_ORPHAN_MINUTES * 60_000, abandoned);
    if (removed > 0) log.warn({ removed }, "removed orphaned sandboxes");
  } catch (error) {
    log.warn({ error: errorMessage(error) }, "sandbox cleanup failed");
  }
};
await sweep();
const sweeper = setInterval(() => void sweep(), 2 * 60_000);

const reporter = once
  ? startReporter({
      id: runnerId,
      store,
      usage: createMachineMonitor(),
      task: () => worker.assignedTask,
      log,
    })
  : undefined;
await worker.start();
log.info(
  {
    workerId,
    mode: env.AF_WORKER_MODE,
    concurrency,
    models: { author: env.AF_AUTHOR_MODEL, reviewer: env.AF_REVIEWER_MODEL },
    sandbox: sandboxes.id,
  },
  "worker started",
);

// The platform stops the worker with SIGTERM and kills it some seconds later;
// locally the same happens on Ctrl-C. Running tasks are interrupted (the
// author's work so far is saved with its task), their sandboxes destroyed and
// the tasks put back in the queue well within that. If something hangs, exit
// anyway: lease recovery and the sandbox sweep cover what is left.
const SHUTDOWN_DEADLINE_MS = 40_000;
let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  log.info({ signal, active: worker.activeCount }, "shutting down");
  clearInterval(sweeper);
  setTimeout(() => {
    log.error({ active: worker.activeCount }, "shutdown took too long; exiting");
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS).unref();
  try {
    await worker.stop();
    await execution?.close();
    await warmWorkspace?.close();
    await reporter?.stop();
    await database?.close();
  } catch (error) {
    log.error({ error: errorMessage(error) }, "shutdown failed");
  }
  log.info({}, "worker stopped");
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
