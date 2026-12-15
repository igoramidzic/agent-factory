/**
 * How much of its CPU and memory this container uses, read from inside it: from
 * the container's own accounting (cgroups) where there is one, else from the
 * machine's, which in a container of its own virtual machine is the same thing.
 */

import { readFileSync } from "node:fs";
import { availableParallelism, cpus, freemem, totalmem } from "node:os";
import type { MachineUsage } from "./ports/runners";

const MB = 1024 * 1024;

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}
const numberIn = (text: string | null): number | null => {
  const value = text === null || text === "" ? NaN : Number(text);
  return Number.isFinite(value) ? value : null;
};
const field = (text: string | null, name: string): number | null =>
  numberIn(new RegExp(`^${name}:?\\s+(\\d+)`, "m").exec(text ?? "")?.[1] ?? null);

function memory(root: string): { used: number; limit: number } {
  const v2 = `${root}/sys/fs/cgroup`;
  const v1 = `${v2}/memory`;
  const meminfo = read(`${root}/proc/meminfo`);
  const totalKb = field(meminfo, "MemTotal");
  const total = totalKb === null ? totalmem() : totalKb * 1024;
  const current =
    numberIn(read(`${v2}/memory.current`)) ?? numberIn(read(`${v1}/memory.usage_in_bytes`));
  if (current !== null) {
    // Files read and not touched lately are given back when memory is short.
    const cache =
      field(read(`${v2}/memory.stat`), "inactive_file") ??
      field(read(`${v1}/memory.stat`), "total_inactive_file") ??
      0;
    const limit =
      numberIn(read(`${v2}/memory.max`)) ?? numberIn(read(`${v1}/memory.limit_in_bytes`));
    return { used: Math.max(0, current - cache), limit: Math.min(limit ?? total, total) };
  }
  const availableKb = field(meminfo, "MemAvailable");
  return { used: total - (availableKb === null ? freemem() : availableKb * 1024), limit: total };
}

function cpuCount(root: string): number {
  const v2 = `${root}/sys/fs/cgroup`;
  const [quota, period] = (read(`${v2}/cpu.max`) ?? "").split(/\s+/).map(Number);
  if (quota && period) return quota / period;
  const v1Quota = numberIn(read(`${v2}/cpu/cpu.cfs_quota_us`));
  const v1Period = numberIn(read(`${v2}/cpu/cpu.cfs_period_us`));
  if (v1Quota && v1Quota > 0 && v1Period) return v1Quota / v1Period;
  return availableParallelism();
}

/** CPU time used so far by everything in the container, in milliseconds. */
function cpuTime(root: string): number {
  const v2 = field(read(`${root}/sys/fs/cgroup/cpu.stat`), "usage_usec");
  if (v2 !== null) return v2 / 1000;
  const v1 = numberIn(read(`${root}/sys/fs/cgroup/cpuacct/cpuacct.usage`));
  if (v1 !== null) return v1 / 1e6;
  return cpus().reduce(
    (sum, { times }) => sum + times.user + times.nice + times.sys + times.irq,
    0,
  );
}

/**
 * Returns a function that says what is in use. The CPU share is measured between
 * looks; looks closer together than `minMs` get the same answer.
 */
export function createMachineMonitor(
  options: { minMs?: number; root?: string; now?: () => number } = {},
): () => MachineUsage {
  const { minMs = 1000, root = "", now = () => performance.now() } = options;
  let before: { at: number; cpu: number; usage: MachineUsage } | null = null;
  return () => {
    const at = now();
    if (before && at - before.at < minMs) return before.usage;
    const count = cpuCount(root);
    const cpu = cpuTime(root);
    const { used, limit } = memory(root);
    const usage: MachineUsage = {
      cpus: Math.round(count * 100) / 100,
      cpuPercent: before
        ? Math.min(
            100,
            Math.max(0, Math.round((100 * (cpu - before.cpu)) / ((at - before.at) * count))),
          )
        : null,
      memUsedMb: Math.round(used / MB),
      memLimitMb: Math.round(limit / MB),
    };
    before = { at, cpu, usage };
    return usage;
  };
}
