import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { errorMessage, loadDotEnv, loadEnv, runTask, type PipelineDeps } from "@af/core";
import { PgStore, createPool } from "@af/db";
import pino from "pino";
import {
  createModelProvider,
  createSandboxRuntime,
  createScmRegistry,
  pipelineConfig,
} from "./providers";
import { Worker } from "./worker";

loadDotEnv();
const env = loadEnv();
const log = pino({ level: env.LOG_LEVEL });
const pool = createPool(env.DATABASE_URL);
const store = new PgStore(pool);
const sandbox = createSandboxRuntime(env);

const deps: PipelineDeps = {
  store,
  scm: createScmRegistry(env),
  model: createModelProvider(env),
  sandboxes: sandbox.provider,
  config: pipelineConfig(env),
};

const workerId = `${hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`;
const worker = new Worker({
  store,
  run: (taskId, signal) => runTask(deps, taskId, { signal }),
  workerId,
  concurrency: env.AF_WORKER_CONCURRENCY,
  leaseMs: env.AF_WORKER_LEASE_SECONDS * 1000,
  maxAttempts: env.AF_WORKER_MAX_ATTEMPTS,
  log,
});

const sweep = async () => {
  try {
    const removed = await sandbox.cleanup();
    if (removed > 0) log.warn({ removed }, "removed orphaned sandboxes");
  } catch (error) {
    log.warn({ error: errorMessage(error) }, "sandbox cleanup failed");
  }
};
await sweep();
const sweeper = setInterval(() => void sweep(), 10 * 60_000);

await worker.start();
log.info(
  {
    workerId,
    concurrency: env.AF_WORKER_CONCURRENCY,
    model: env.AF_MODEL_PROVIDER,
    sandbox: `${env.AF_SANDBOX_PROVIDER}/${env.AF_SANDBOX_RUNTIME}`,
  },
  "worker started",
);

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  log.info({ signal, active: worker.activeCount }, "shutting down");
  clearInterval(sweeper);
  await worker.stop();
  await store.close();
  await pool.end();
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
