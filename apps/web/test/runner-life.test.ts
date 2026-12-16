import { describe, expect, it } from "vitest";
import { lifeParts, STARTING, stepTotals } from "../src/lib/runner-life";

const at = (seconds: number) => new Date(seconds * 1000).toISOString();
const step = (name: string, seconds: number) => ({ taskId: "t", step: name, at: at(seconds) });
const sample = (seconds: number, cpuPercent: number | null, memUsedMb: number | null) => ({
  at: at(seconds),
  cpuPercent,
  memUsedMb,
  taskId: "t",
});

describe("lifeParts", () => {
  it("cuts its life at each step, starting up before the first", () => {
    const parts = lifeParts(
      [step("workspace", 10), step("implement", 30), step("review", 70), step("implement", 80)],
      0,
      100_000,
    );
    expect(parts.map((part) => [part.step, part.from / 1000, part.to / 1000])).toEqual([
      [STARTING, 0, 10],
      ["workspace", 10, 30],
      ["implement", 30, 70],
      ["review", 70, 80],
      ["implement", 80, 100],
    ]);
  });

  it("counts the wait before the container event as part of a single startup", () => {
    const parts = lifeParts([step("container", 0.001), step("workspace", 78.001)], 0, 80_000);
    expect(parts).toEqual([
      { step: "container", from: 0, to: 78_001 },
      { step: "workspace", from: 78_001, to: 80_000 },
    ]);
    const totals = stepTotals(parts, [sample(0, 10, 50), sample(1, 30, 100)]);
    expect(totals[0]).toMatchObject({
      label: "Starting a container",
      ms: 78_001,
      times: 1,
      cpuAverage: 20,
    });
  });

  it("keeps steps begun just outside its life inside it", () => {
    const parts = lifeParts([step("implement", -5), step("publish", 120)], 0, 100_000);
    expect(parts.map((part) => [part.step, part.from / 1000, part.to / 1000])).toEqual([
      ["implement", 0, 100],
    ]);
  });

  it("is all starting up when no step began", () => {
    expect(lifeParts([], 0, 5000)).toEqual([{ step: STARTING, from: 0, to: 5000 }]);
  });
});

describe("stepTotals", () => {
  it("adds a step's turns up, with the CPU and memory of its own reports", () => {
    const parts = lifeParts(
      [step("implement", 10), step("review", 20), step("implement", 30)],
      0,
      40_000,
    );
    const totals = stepTotals(parts, [
      sample(5, 90, 100),
      sample(15, 20, 500),
      sample(25, 60, 300),
      sample(35, 40, 800),
      sample(36, null, null),
    ]);
    expect(totals).toEqual([
      expect.objectContaining({ step: STARTING, ms: 10_000, times: 1, cpuPeak: 90 }),
      expect.objectContaining({
        step: "implement",
        ms: 20_000,
        times: 2,
        cpuAverage: 30,
        cpuPeak: 40,
        memPeakMb: 800,
      }),
      expect.objectContaining({ step: "review", ms: 10_000, times: 1, cpuAverage: 60 }),
    ]);
  });
});
