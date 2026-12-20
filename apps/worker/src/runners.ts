/**
 * What a dispatching worker starts for a queued task (AF_RUNNER). Every runner is
 * this same worker program in `once` mode, somewhere else.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { gcpAccessToken } from "@af/db";
import {
  managedWorkspaceRoute,
  supportsWorkspaceRoute,
  type Env,
  type WorkspaceRoute,
} from "@af/core";
import type { RunnerLauncher } from "./dispatcher";

/** Select a compatible pool without passing task data or overrides to a job. */
function requireManagedRunner(route?: WorkspaceRoute) {
  if (!supportsWorkspaceRoute([managedWorkspaceRoute], route))
    throw new Error("Unsupported workspace route for managed runner.");
}

export interface CloudRunJobOptions {
  /** `projects/<project>/locations/<region>/jobs/<name>`. */
  job: string;
  apiUrl: string;
  /** The service account's access token. */
  token: () => Promise<string>;
  fetch?: typeof globalThis.fetch;
}

/**
 * Starts one execution of a Cloud Run job, with nothing overridden: the job is
 * deployed with the runner's command, size and settings, and the caller needs only
 * `run.jobs.run` on it (roles/run.jobsExecutor or roles/run.invoker).
 */
export function cloudRunJobLauncher(options: CloudRunJobOptions): RunnerLauncher {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const url = `${options.apiUrl.replace(/\/+$/, "")}/v2/${options.job}:run`;
  return async (route) => {
    requireManagedRunner(route);
    const token = await options.token();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "{}",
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
          ? " The service account needs roles/run.jobsExecutor (or roles/run.invoker) on the job."
          : response.status === 404
            ? " Check AF_RUNNER_CLOUD_RUN_JOB: project, region and job name."
            : "";
      throw new Error(
        `Cloud Run refused to run ${options.job}: HTTP ${response.status} ${text.slice(0, 500)}.${hint}`,
      );
    }
    try {
      // A long-running operation; its metadata is the execution being created.
      const body = JSON.parse(text) as { name?: unknown; metadata?: { name?: unknown } };
      const execution = body.metadata?.name ?? body.name;
      if (typeof execution === "string" && execution) return execution.split("/").pop() || null;
    } catch {
      // Started all the same.
    }
    return null;
  };
}

/** A `once` worker as a child of this one, with this one's environment. */
export function processLauncher(log: (line: string) => void): RunnerLauncher {
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  return (route) =>
    new Promise((resolve, reject) => {
      requireManagedRunner(route);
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

export function createRunnerLauncher(env: Env, log: (line: string) => void): RunnerLauncher {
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
  });
}
