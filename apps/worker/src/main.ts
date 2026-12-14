import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { errorMessage, loadDotEnv, loadEnv, runTask, type PipelineDeps } from "@af/core";
import { PgStore, createPool } from "@af/db";
import pino from "pino";
import { createModelRegistry } from "./models";
import {
  cliAgentConfig,
  createSandboxProvider,
  createScmRegistry,
  pipelineConfig,
} from "./providers";
import { abandonedWhenUnleased, labelledByWorker } from "./sandboxes";
import { Worker } from "./worker";

loadDotEnv();
const env = loadEnv();
const log = pino({ level: env.LOG_LEVEL });
const pool = createPool(env.DATABASE_URL, { auth: env.AF_DB_AUTH, schema: env.AF_DB_SCHEMA });
const store = new PgStore(pool);
const workerId = `${hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`;
const sandboxes = labelledByWorker(createSandboxProvider(env), workerId);
// The agent is either a CLI inside each sandbox, or the model loop in this process.
const cli = cliAgentConfig(env);
const models = cli ? undefined : createModelRegistry(env);
if (models) {
  // Fail at start, not on the first task, if a configured model has no provider or key.
  for (const name of new Set([env.AF_AUTHOR_MODEL, env.AF_REVIEWER_MODEL, env.AF_RESOLVER_MODEL])) {
    models.languageModel(name);
  }
}

const deps: PipelineDeps = {
  store,
  scm: createScmRegistry(env),
  models,
  cli,
  sandboxes,
  config: pipelineConfig(env),
};

const worker = new Worker({
  store,
  run: (taskId, signal) => runTask(deps, taskId, { signal }),
  workerId,
  concurrency: env.AF_WORKER_CONCURRENCY,
  leaseMs: env.AF_WORKER_LEASE_SECONDS * 1000,
  maxAttempts: env.AF_WORKER_MAX_ATTEMPTS,
  log,
});

// Sandboxes of workers that are gone (any worker, this one's predecessors
// included) go once their task has no lease from them; unlabelled ones by age.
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

await worker.start();
log.info(
  {
    workerId,
    concurrency: env.AF_WORKER_CONCURRENCY,
    ...(cli
      ? { agent: { cli: cli.name, model: cli.model ?? "the CLI's default" } }
      : { models: { author: env.AF_AUTHOR_MODEL, reviewer: env.AF_REVIEWER_MODEL } }),
    sandbox: sandboxes.id,
  },
  "worker started",
);

// Fly stops a Machine with kill_signal (SIGTERM, fly.toml) and kills it kill_timeout
// later; locally the same happens on Ctrl-C. Running tasks are interrupted (an
// agent CLI's work so far is saved with its task), their sandboxes destroyed and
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
    await store.close();
    await pool.end();
  } catch (error) {
    log.error({ error: errorMessage(error) }, "shutdown failed");
  }
  log.info({}, "worker stopped");
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
