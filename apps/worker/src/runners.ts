/**
 * What a dispatching worker starts for a queued task (AF_RUNNER). Every runner is
 * this same worker program in `once` mode, somewhere else.
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { gcpAccessToken, type PgStore } from "@af/db";
import type { Env } from "@af/core";
import type { RunnerLauncher } from "./dispatcher";

export interface CloudRunJobOptions {
  /** `projects/<project>/locations/<region>/jobs/<name>`. */
  job: string;
  apiUrl: string;
  /** The service account's access token. */
  token: () => Promise<string>;
  fetch?: typeof globalThis.fetch;
  assignment?: { store: Pick<PgStore, "reserveRunner" | "bindRunner">; graceMs: number };
}

/** Cloud SQL jobs get one random grant, never the service's DB settings. */
export function cloudRunJobLauncher(options: CloudRunJobOptions) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const url = `${options.apiUrl.replace(/\/+$/, "")}/v2/${options.job}:run`;
  async function launch(grant?: string): Promise<string | null> {
    const token = await options.token();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        redirect: "error",
        body: grant
          ? JSON.stringify({
              overrides: {
                containerOverrides: [{ env: [{ name: "AF_RUNNER_GRANT", value: grant }] }],
              },
            })
          : "{}",
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new Error(
        `Could not reach the Cloud Run API at ${options.apiUrl}: ${(error as Error).message}. Check that this network (and its proxy) lets the service call it.`,
        { cause: error },
      );
    }
    const text = await response.text();
    if (!response.ok) {
      const hint =
        response.status === 403
          ? grant
            ? " The dispatcher needs roles/run.jobsExecutorWithOverrides on the job."
            : " The service account needs roles/run.jobsExecutor (or roles/run.invoker) on the job."
          : response.status === 404
            ? " Check AF_RUNNER_CLOUD_RUN_JOB: project, region and job name."
            : "";
      throw new Error(
        `Cloud Run refused to run ${options.job}: HTTP ${response.status} ${grant ? "" : text.slice(0, 500)}.${hint}`,
      );
    }
    try {
      // A long-running operation; its metadata is the execution being created.
      const body = JSON.parse(text) as { name?: unknown; metadata?: { name?: unknown } };
      const execution = body.metadata?.name ?? body.name;
      if (grant && (typeof execution !== "string" || !execution.includes("/executions/")))
        return null;
      if (typeof execution === "string" && execution) return execution.split("/").pop() || null;
    } catch {
      // Started all the same.
    }
    return null;
  }
  return async (taskId?: string) => {
    const assignment = options.assignment;
    if (!assignment) return launch();
    if (!taskId) throw new Error("A Cloud SQL runner must be assigned a task.");
    const grant = randomBytes(32).toString("base64url");
    const hash = createHash("sha256").update(grant).digest("hex");
    if (!(await assignment.store.reserveRunner(taskId, hash, assignment.graceMs)))
      return false as const;
    try {
      const execution = await launch(grant);
      if (!execution) throw new Error("Cloud Run did not identify the execution.");
      await assignment.store.bindRunner(hash, execution);
      return execution;
    } catch (error) {
      await assignment.store.bindRunner(hash, null);
      throw error;
    }
  };
}

/** A `once` worker as a child of this one, with this one's environment. */
export function processLauncher(log: (line: string) => void): RunnerLauncher {
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  return () =>
    new Promise((resolve, reject) => {
      const id = `process-${randomBytes(3).toString("hex")}`;
      const child = spawn(process.execPath, ["--import", "tsx", main], {
        env: { ...process.env, AF_WORKER_MODE: "once", AF_RUNNER_ID: id },
        stdio: "inherit",
      });
      child.once("error", reject);
      child.once("spawn", () => resolve(id));
      child.once("exit", (code, signal) => log(`runner ${id} ended (${signal ?? code})`));
    });
}

export function createRunnerLauncher(
  env: Env,
  store: PgStore,
  log: (line: string) => void,
): RunnerLauncher {
  if (env.AF_RUNNER === "process") return processLauncher(log);
  if (!env.AF_RUNNER_CLOUD_RUN_JOB) {
    throw new Error(
      "AF_WORKER_MODE=dispatch with AF_RUNNER=cloud-run-job needs AF_RUNNER_CLOUD_RUN_JOB: projects/<project>/locations/<region>/jobs/<name>.",
    );
  }
  return cloudRunJobLauncher({
    job: env.AF_RUNNER_CLOUD_RUN_JOB,
    apiUrl: env.AF_RUNNER_CLOUD_RUN_API,
    token: gcpAccessToken(),
    ...(env.AF_CLOUD_SQL_INSTANCE && {
      assignment: { store, graceMs: env.AF_RUNNER_START_SECONDS * 1000 },
    }),
  });
}
