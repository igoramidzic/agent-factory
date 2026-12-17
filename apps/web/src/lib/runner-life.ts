/**
 * Where a container's time went: its life cut at each step its tasks began, with what
 * it took in each part. Pure: the runner's detail in, the parts out.
 */
import type { RunnerDetailResponse } from "@af/core/api-contract";
import { STEP_LABEL } from "@/lib/steps";

/** Before its first step: the machine starting, and the task being picked up. */
export const STARTING = "starting";

export interface LifePart {
  step: string;
  from: number;
  to: number;
}

export interface StepTotal {
  step: string;
  label: string;
  ms: number;
  /** How many times it began: a step done again after a review comes back. */
  times: number;
  cpuAverage: number | null;
  cpuPeak: number | null;
  memPeakMb: number | null;
}

export const stepLabel = (step: string): string =>
  step === STARTING ? "Starting up" : (STEP_LABEL[step] ?? step);

/** Each step its own colour, the same on every page; status colours stay for status. */
const STEP_COLOR: Record<string, string> = {
  [STARTING]: "var(--muted-foreground)",
  idle: "var(--muted-foreground)",
  container: "var(--muted-foreground)",
  resolve: "var(--chart-3)",
  workspace: "var(--chart-4)",
  setup: "var(--chart-2)",
  implement: "var(--chart-5)",
  verify: "var(--chart-6)",
  review: "var(--chart-7)",
  publish: "var(--chart-8)",
};
export const stepColor = (step: string): string => STEP_COLOR[step] ?? "var(--chart-1)";

/** Its life from `from` to `to`, one part per step begun, in order. */
export function lifeParts(
  steps: RunnerDetailResponse["steps"],
  from: number,
  to: number,
): LifePart[] {
  const parts: LifePart[] = [];
  let at = from;
  let step = STARTING;
  for (const next of steps) {
    // The first container event marks startup already in progress.
    if (step === STARTING && next.step === "container") {
      step = next.step;
      continue;
    }
    const begins = Math.min(to, Math.max(from, new Date(next.at).getTime()));
    if (begins > at) parts.push({ step, from: at, to: begins });
    at = Math.max(at, begins);
    step = next.step;
  }
  if (to > at) parts.push({ step, from: at, to });
  return parts;
}

/** Each step once, in the order first begun: its time, and the CPU and memory it took. */
export function stepTotals(
  parts: readonly LifePart[],
  samples: RunnerDetailResponse["samples"],
): StepTotal[] {
  const totals = new Map<string, StepTotal & { cpuSum: number; cpuCount: number }>();
  for (const part of parts) {
    const total = totals.get(part.step) ?? {
      step: part.step,
      label: stepLabel(part.step),
      ms: 0,
      times: 0,
      cpuAverage: null,
      cpuPeak: null,
      memPeakMb: null,
      cpuSum: 0,
      cpuCount: 0,
    };
    total.ms += part.to - part.from;
    total.times += 1;
    for (const sample of samples) {
      const at = new Date(sample.at).getTime();
      if (at < part.from || at >= part.to) continue;
      if (sample.cpuPercent !== null) {
        total.cpuSum += sample.cpuPercent;
        total.cpuCount += 1;
        total.cpuPeak = Math.max(total.cpuPeak ?? 0, sample.cpuPercent);
      }
      if (sample.memUsedMb !== null) {
        total.memPeakMb = Math.max(total.memPeakMb ?? 0, sample.memUsedMb);
      }
    }
    totals.set(part.step, total);
  }
  return [...totals.values()].map(({ cpuSum, cpuCount, ...total }) => ({
    ...total,
    cpuAverage: cpuCount > 0 ? cpuSum / cpuCount : null,
  }));
}
