import type { Env } from "@af/core";

/**
 * Where a runner's own output is read, by its id, for the link on its page. A Cloud
 * Run job's executions log to Cloud Logging; the console shows one execution's logs
 * at a page built from the job's project and region.
 */
export function runnerLogsUrl(
  env: Pick<Env, "AF_RUNNER_LOGS_URL" | "AF_RUNNER" | "AF_RUNNER_CLOUD_RUN_JOB">,
): ((id: string) => string | null) | undefined {
  const template = env.AF_RUNNER_LOGS_URL;
  if (template === "none") return undefined;
  if (template) return (id) => template.replaceAll("{id}", encodeURIComponent(id));
  if (env.AF_RUNNER !== "cloud-run-job" || !env.AF_RUNNER_CLOUD_RUN_JOB) return undefined;
  const [, project, , region] = env.AF_RUNNER_CLOUD_RUN_JOB.split("/");
  return (id) =>
    `https://console.cloud.google.com/run/jobs/executions/details/${region}/${encodeURIComponent(id)}/logs?project=${project}`;
}
