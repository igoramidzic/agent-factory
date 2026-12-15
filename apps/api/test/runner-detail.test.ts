import type { RunnerSample } from "@af/core";
import { describe, expect, it } from "vitest";
import { thinSamples } from "../src/app";
import { runnerLogsUrl } from "../src/runner-logs";

const sample = (i: number, cpu: number | null): RunnerSample => ({
  at: new Date(1_000_000 + i * 5000),
  taskId: "t",
  cpuPercent: cpu,
  memUsedMb: 100 + i,
});

describe("thinSamples", () => {
  it("leaves a short life alone", () => {
    const samples = [sample(0, 1), sample(1, 2)];
    expect(thinSamples(samples, 10)).toBe(samples);
  });

  it("keeps the peak when it thins", () => {
    const samples = Array.from({ length: 1000 }, (_, i) => sample(i, i === 517 ? 99 : 5));
    const thin = thinSamples(samples, 100);
    expect(thin).toHaveLength(100);
    expect(Math.max(...thin.map((s) => s.cpuPercent ?? 0))).toBe(99);
    expect(thin.at(-1)!.at).toEqual(samples.at(-1)!.at);
    expect(thin.at(-1)!.memUsedMb).toBe(1099);
  });

  it("says nothing for a run with no figures", () => {
    const thin = thinSamples([sample(0, null), sample(1, null), sample(2, 3)], 2);
    expect(thin[0]!.cpuPercent).toBeNull();
  });
});

describe("runnerLogsUrl", () => {
  const job = "projects/p-1/locations/us-east4/jobs/the-runner";

  it("points at the execution's logs in the console", () => {
    const url = runnerLogsUrl({ AF_RUNNER: "cloud-run-job", AF_RUNNER_CLOUD_RUN_JOB: job });
    expect(url?.("the-runner-abc12")).toBe(
      "https://console.cloud.google.com/run/jobs/executions/details/us-east4/the-runner-abc12/logs?project=p-1",
    );
  });

  it("takes a template instead, or none", () => {
    const env = { AF_RUNNER: "cloud-run-job" as const, AF_RUNNER_CLOUD_RUN_JOB: job };
    expect(runnerLogsUrl({ ...env, AF_RUNNER_LOGS_URL: "https://logs/{id}?x" })?.("a b")).toBe(
      "https://logs/a%20b?x",
    );
    expect(runnerLogsUrl({ ...env, AF_RUNNER_LOGS_URL: "none" })).toBeUndefined();
    expect(runnerLogsUrl({ AF_RUNNER: "process" })).toBeUndefined();
  });
});
