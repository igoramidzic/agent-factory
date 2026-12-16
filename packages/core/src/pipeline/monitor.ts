import type { ExecOptions, ExecResult, Sandbox } from "../ports/sandbox";

/**
 * What the sandbox is doing while a long command runs: whether it is short of CPU
 * or memory, and which processes hold it. Sampled with a second, cheap command
 * beside the running one, so a slow tool call can be told apart from a slow model.
 */
export interface SandboxStats {
  /** The longest-running command in flight, first line, shortened. */
  command: string;
  /** How long that command has been running. */
  runningMs: number;
  cpus: number;
  /** Share of all CPUs busy since the previous sample (0-100); null on the first. */
  cpuPercent: number | null;
  load1: number;
  memUsedMb: number;
  memTotalMb: number;
  /** Processes the kernel killed for want of memory since the sandbox started. */
  oomKills: number;
  /** The processes holding the most memory. */
  top: { rssMb: number; command: string }[];
}

export interface MonitorOptions {
  /** Default stop signal for setup, checks and tools that have none of their own. */
  signal?: AbortSignal;
  report: (stats: SandboxStats) => void | Promise<void>;
  /** A command is sampled once it has run this long, then every `intervalMs`. */
  afterMs?: number;
  intervalMs?: number;
  /** Gap between the CPU baseline and the first sample. */
  baselineGapMs?: number;
}

// One line per section, in a fixed order. Only /proc and ps: no extra tools needed,
// and ps is optional (the section is just empty without it).
export const SAMPLE_COMMAND = [
  "head -1 /proc/stat",
  "echo @@",
  "cat /proc/loadavg",
  "echo @@",
  "grep -E '^(MemTotal|MemAvailable):' /proc/meminfo",
  "echo @@",
  "grep -E '^oom_kill ' /proc/vmstat",
  "echo @@",
  "nproc",
  "echo @@",
  "ps -eo rss=,args= --sort=-rss 2>/dev/null | head -3",
].join("; ");

interface CpuTimes {
  busy: number;
  total: number;
}

export interface ParsedSample {
  cpu: CpuTimes | null;
  load1: number;
  memUsedMb: number;
  memTotalMb: number;
  oomKills: number;
  cpus: number;
  top: { rssMb: number; command: string }[];
}

export function parseSample(output: string): ParsedSample {
  const [stat = "", loadavg = "", meminfo = "", vmstat = "", nproc = "", ps = ""] =
    output.split("@@");
  const fields = stat.trim().split(/\s+/).slice(1).map(Number);
  // user nice system idle iowait irq softirq steal: idle and iowait are not busy.
  const cpu =
    fields.length >= 4 && fields.every(Number.isFinite)
      ? (() => {
          const total = fields.slice(0, 8).reduce((sum, n) => sum + n, 0);
          const idle = (fields[3] ?? 0) + (fields[4] ?? 0);
          return { busy: total - idle, total };
        })()
      : null;
  const kb = (name: string): number => {
    const match = new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(meminfo);
    return match ? Number(match[1]) : 0;
  };
  const total = kb("MemTotal");
  const available = kb("MemAvailable");
  const top = ps
    .trim()
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({
      rssMb: Math.round(Number(match[1]) / 1024),
      command: (match[2] ?? "").slice(0, 120),
    }));
  return {
    cpu,
    load1: Number(loadavg.trim().split(/\s+/)[0]) || 0,
    memUsedMb: Math.round((total - available) / 1024),
    memTotalMb: Math.round(total / 1024),
    oomKills: Number(/oom_kill\s+(\d+)/.exec(vmstat)?.[1] ?? 0),
    cpus: Number(nproc.trim()) || 1,
    top,
  };
}

/** One line for logs and terminals: `cpu 97% of 4 · mem 6.1/7.8 GB · load 4.2 · ...`. */
export function describeStats(stats: SandboxStats): string {
  const gb = (mb: number) => (mb / 1024).toFixed(1);
  const parts = [
    `${Math.round(stats.runningMs / 1000)}s into \`${stats.command}\``,
    `cpu ${stats.cpuPercent === null ? "?" : `${stats.cpuPercent}%`} of ${stats.cpus}`,
    `mem ${gb(stats.memUsedMb)}/${gb(stats.memTotalMb)} GB`,
    `load ${stats.load1.toFixed(1)}`,
  ];
  if (stats.oomKills > 0) parts.push(`OOM kills: ${stats.oomKills}`);
  const top = stats.top[0];
  if (top) parts.push(`biggest: ${top.command.slice(0, 60)} (${gb(top.rssMb)} GB)`);
  return `Sandbox: ${parts.join(" · ")}`;
}

/**
 * Wraps a sandbox so that any command running longer than `afterMs` is sampled
 * every `intervalMs` until it ends. Sampling failures are ignored: watching must
 * never break the work it watches.
 */
export function monitorSandbox(sandbox: Sandbox, options: MonitorOptions): Sandbox {
  const afterMs = options.afterMs ?? 15_000;
  const intervalMs = options.intervalMs ?? 15_000;
  const baselineGapMs = options.baselineGapMs ?? 2_000;
  const running = new Map<number, { command: string; started: number }>();
  let nextId = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let sampling = false;
  let previous: CpuTimes | null = null;

  const sample = async (): Promise<void> => {
    if (sampling) return;
    const now = Date.now();
    const oldest = [...running.values()].sort((a, b) => a.started - b.started)[0];
    if (!oldest || now - oldest.started < afterMs) return;
    sampling = true;
    try {
      const read = async (): Promise<ParsedSample | null> => {
        const result = await sandbox.exec(SAMPLE_COMMAND, { timeoutMs: 10_000 });
        return result.stdout.includes("@@") ? parseSample(result.stdout) : null;
      };
      // The CPU share is a difference: the first time, take a baseline just before.
      if (!previous) {
        previous = (await read())?.cpu ?? null;
        await new Promise((resolve) => setTimeout(resolve, baselineGapMs));
      }
      const parsed = await read();
      if (!parsed) return;
      const cpuPercent =
        parsed.cpu && previous && parsed.cpu.total > previous.total
          ? Math.round(
              (100 * (parsed.cpu.busy - previous.busy)) / (parsed.cpu.total - previous.total),
            )
          : null;
      if (parsed.cpu) previous = parsed.cpu;
      if (!running.size) return;
      await options.report({
        command: oldest.command,
        runningMs: Date.now() - oldest.started,
        cpus: parsed.cpus,
        cpuPercent,
        load1: parsed.load1,
        memUsedMb: parsed.memUsedMb,
        memTotalMb: parsed.memTotalMb,
        oomKills: parsed.oomKills,
        top: parsed.top,
      });
    } catch {
      // Ignore: see above.
    } finally {
      sampling = false;
    }
  };

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
    previous = null;
  };

  return {
    id: sandbox.id,
    workdir: sandbox.workdir,
    async exec(command: string, execOptions?: ExecOptions): Promise<ExecResult> {
      const id = nextId++;
      running.set(id, {
        command: (command.split("\n")[0] ?? "").slice(0, 100),
        started: Date.now(),
      });
      timer ??= setInterval(() => void sample(), intervalMs);
      timer.unref?.();
      try {
        const signal = options.signal;
        if (!signal || execOptions?.signal) return await sandbox.exec(command, execOptions);
        signal.throwIfAborted();
        const result = await sandbox.exec(command, { ...execOptions, signal });
        // An interrupted command is not a failed check.
        signal.throwIfAborted();
        return result;
      } finally {
        running.delete(id);
        if (running.size === 0) stop();
      }
    },
    readFile: (path) => sandbox.readFile(path),
    writeFile: (path, data) => sandbox.writeFile(path, data),
    async destroy() {
      stop();
      await sandbox.destroy();
    },
  };
}
