import { describe, expect, it } from "vitest";
import type { ExecResult, Sandbox } from "../src/ports/sandbox";
import {
  SAMPLE_COMMAND,
  describeStats,
  monitorSandbox,
  parseSample,
  type SandboxStats,
} from "../src/pipeline/monitor";

// user nice system idle iowait irq softirq steal
function sampleOutput(busy: number, idle: number, extra: { oom?: number } = {}): string {
  return [
    `cpu  ${busy} 0 0 ${idle} 0 0 0 0 0 0`,
    "@@",
    "3.90 2.10 1.00 5/300 1234",
    "@@",
    "MemTotal:        8000000 kB\nMemAvailable:    2000000 kB",
    "@@",
    `oom_kill ${extra.oom ?? 0}`,
    "@@",
    "4",
    "@@",
    "5242880 node /app/node_modules/.bin/vitest run --project web\n 102400 bash -lc pnpm test",
  ].join("\n");
}

const ok = (stdout: string): ExecResult => ({ exitCode: 0, stdout, stderr: "", timedOut: false });

/** A sandbox whose `sleep <ms>` takes that long and whose CPU counters climb on each read. */
function fakeSandbox(options: { failSamples?: boolean } = {}) {
  let reads = 0;
  const commands: string[] = [];
  const sandbox: Sandbox = {
    id: "sb",
    workdir: "/w",
    async exec(command) {
      if (command === SAMPLE_COMMAND) {
        if (options.failSamples) throw new Error("exec endpoint down");
        reads += 1;
        // Each read: 300 busy and 100 idle ticks more, so 75% busy between reads.
        return ok(sampleOutput(reads * 300, reads * 100, { oom: reads > 2 ? 1 : 0 }));
      }
      commands.push(command);
      const ms = Number(/^sleep (\d+)/.exec(command)?.[1] ?? 0);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return ok(`done ${command}`);
    },
    readFile: async () => new Uint8Array(),
    writeFile: async () => undefined,
    destroy: async () => undefined,
  };
  return { sandbox, commands, reads: () => reads };
}

describe("parseSample", () => {
  it("reads CPU, load, memory, OOM kills and the biggest processes", () => {
    const parsed = parseSample(sampleOutput(300, 100, { oom: 2 }));
    expect(parsed.cpu).toEqual({ busy: 300, total: 400 });
    expect(parsed.load1).toBe(3.9);
    expect(parsed.memTotalMb).toBe(7813);
    expect(parsed.memUsedMb).toBe(5859);
    expect(parsed.oomKills).toBe(2);
    expect(parsed.cpus).toBe(4);
    expect(parsed.top[0]).toEqual({
      rssMb: 5120,
      command: "node /app/node_modules/.bin/vitest run --project web",
    });
  });

  it("copes with a sandbox that has no ps", () => {
    const parsed = parseSample(sampleOutput(1, 1).replace(/@@\n5242880[\s\S]*$/, "@@\n"));
    expect(parsed.top).toEqual([]);
    expect(parsed.cpus).toBe(4);
  });
});

describe("monitorSandbox", () => {
  it("samples a long command and reports the CPU share between readings", async () => {
    const { sandbox, commands } = fakeSandbox();
    const reports: SandboxStats[] = [];
    const watched = monitorSandbox(sandbox, {
      report: (stats) => void reports.push(stats),
      afterMs: 20,
      intervalMs: 30,
      baselineGapMs: 5,
    });
    const result = await watched.exec("sleep 200");
    expect(result.stdout).toBe("done sleep 200");
    expect(commands).toEqual(["sleep 200"]);
    expect(reports.length).toBeGreaterThan(0);
    const first = reports[0]!;
    expect(first.command).toBe("sleep 200");
    expect(first.cpuPercent).toBe(75);
    expect(first.cpus).toBe(4);
    expect(first.top[0]?.rssMb).toBe(5120);
    expect(reports.some((stats) => stats.oomKills === 1)).toBe(true);
  });

  it("leaves short commands alone and stops sampling when nothing runs", async () => {
    const { sandbox, reads } = fakeSandbox();
    const reports: SandboxStats[] = [];
    const watched = monitorSandbox(sandbox, {
      report: (stats) => void reports.push(stats),
      afterMs: 500,
      intervalMs: 20,
      baselineGapMs: 5,
    });
    await watched.exec("sleep 60");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(reports).toEqual([]);
    expect(reads()).toBe(0);
  });

  it("never lets a failing sample break the command it watches", async () => {
    const { sandbox } = fakeSandbox({ failSamples: true });
    const reports: SandboxStats[] = [];
    const watched = monitorSandbox(sandbox, {
      report: (stats) => void reports.push(stats),
      afterMs: 10,
      intervalMs: 15,
      baselineGapMs: 1,
    });
    const result = await watched.exec("sleep 80");
    expect(result.exitCode).toBe(0);
    expect(reports).toEqual([]);
  });
});

describe("describeStats", () => {
  it("fits the picture in one line", () => {
    const line = describeStats({
      command: "pnpm exec vitest run --project web",
      runningMs: 47_000,
      cpus: 4,
      cpuPercent: 26,
      load1: 1.1,
      memUsedMb: 7400,
      memTotalMb: 7813,
      oomKills: 1,
      top: [{ rssMb: 5120, command: "node vitest" }],
    });
    expect(line).toBe(
      "Sandbox: 47s into `pnpm exec vitest run --project web` · cpu 26% of 4 · mem 7.2/7.6 GB · load 1.1 · OOM kills: 1 · biggest: node vitest (5.0 GB)",
    );
  });
});
