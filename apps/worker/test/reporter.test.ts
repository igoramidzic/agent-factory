import type { RunnerRegistry } from "@af/core";
import { expect, it, vi } from "vitest";
import { startReporter } from "../src/reporter";

it("skips overlapping reports, drains before reporting shutdown and logs repeated failures once", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const reportRunner = vi
    .fn<RunnerRegistry["reportRunner"]>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(pending)
    .mockRejectedValue(new Error("still offline"));

  const reporter = startReporter({
    id: "run-a",
    store: { reportRunner },
    task: () => "task-a",
    usage: () => ({ cpus: 2, cpuPercent: 20, memUsedMb: 42, memLimitMb: 1024 }),
    log,
    everyMs: 100,
  });
  await vi.advanceTimersByTimeAsync(500);
  expect(reportRunner).toHaveBeenCalledTimes(2);
  expect(reportRunner).toHaveBeenLastCalledWith(
    expect.objectContaining({ taskId: "task-a", ended: false }),
  );

  const stopped = reporter.stop();
  await vi.advanceTimersByTimeAsync(100);
  expect(reportRunner).toHaveBeenCalledTimes(2);
  finish();
  await stopped;
  await vi.advanceTimersByTimeAsync(500);
  expect(reportRunner).toHaveBeenCalledTimes(3);
  expect(reportRunner).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "run-a", ended: true }),
  );
  expect(log.warn).toHaveBeenCalledTimes(1);
});
