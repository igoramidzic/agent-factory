import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMachineMonitor } from "../src/machine";

const MB = 1024 * 1024;

describe("what a container uses", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "af-machine-"));
    await put("proc/meminfo", `MemTotal: ${8192 * 1024} kB\nMemAvailable: ${6144 * 1024} kB\n`);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));
  const put = async (file: string, text: string) => {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${text}\n`);
  };

  it("reads the container's own accounting (cgroup v2)", async () => {
    let now = 0;
    await put("sys/fs/cgroup/cpu.max", "200000 100000");
    await put("sys/fs/cgroup/cpu.stat", "usage_usec 1000000");
    await put("sys/fs/cgroup/memory.current", String(900 * MB));
    await put("sys/fs/cgroup/memory.max", String(4096 * MB));
    await put("sys/fs/cgroup/memory.stat", `anon 1\ninactive_file ${100 * MB}`);
    const usage = createMachineMonitor({ root, now: () => now, minMs: 1000 });
    expect(usage()).toEqual({ cpus: 2, cpuPercent: null, memUsedMb: 800, memLimitMb: 4096 });

    // One of the two CPUs busy for all of five seconds.
    await put("sys/fs/cgroup/cpu.stat", "usage_usec 6000000");
    now = 5000;
    expect(usage().cpuPercent).toBe(50);
    now = 5500;
    await put("sys/fs/cgroup/cpu.stat", "usage_usec 9000000");
    expect(usage().cpuPercent).toBe(50);
  });

  it("reads the older kind (cgroup v1), whose 'no limit' is an enormous number", async () => {
    await put("sys/fs/cgroup/cpu/cpu.cfs_quota_us", "100000");
    await put("sys/fs/cgroup/cpu/cpu.cfs_period_us", "100000");
    await put("sys/fs/cgroup/cpuacct/cpuacct.usage", "1000");
    await put("sys/fs/cgroup/memory/memory.usage_in_bytes", String(300 * MB));
    await put("sys/fs/cgroup/memory/memory.limit_in_bytes", "9223372036854771712");
    expect(createMachineMonitor({ root })()).toMatchObject({
      cpus: 1,
      memUsedMb: 300,
      memLimitMb: 8192,
    });
  });

  it("falls back to the machine's figures", () => {
    expect(createMachineMonitor({ root })()).toMatchObject({ memUsedMb: 2048, memLimitMb: 8192 });
  });
});
