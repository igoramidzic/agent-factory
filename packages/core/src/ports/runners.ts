/** What this container has, and how much of it is in use. */
export interface MachineUsage {
  cpus: number;
  /** Share of all of `cpus` in use (0-100) since the last look; null on the first. */
  cpuPercent: number | null;
  memUsedMb: number;
  memLimitMb: number;
}

/** What a runner says about itself every few seconds. */
export interface RunnerReport {
  id: string;
  /** The task in hand; null when there is none (yet, or any more). */
  taskId: string | null;
  startedAt: Date;
  usage: MachineUsage;
  /** True in the last report: it is about to exit. */
  ended: boolean;
}

export interface RunnerRecord {
  id: string;
  /** The task it was started for, or the last one it worked on. */
  taskId: string | null;
  startedAt: Date;
  /** Its last report; null while it has made none. */
  seenAt: Date | null;
  endedAt: Date | null;
  cpus: number | null;
  cpuPercent: number | null;
  memUsedMb: number | null;
  memLimitMb: number | null;
  memPeakMb: number | null;
  /** The highest cpuPercent it reported. */
  cpuPeakPercent: number | null;
}

/** One of a runner's reports, kept for its history. */
export interface RunnerSample {
  at: Date;
  taskId: string | null;
  cpuPercent: number | null;
  memUsedMb: number | null;
}

/** Where a page of runner history starts: after this runner, by start time then id. */
export interface RunnerHistoryPage {
  limit: number;
  after?: { startedAt: Date; id: string };
}

/** A pipeline step beginning, from a task's `step.started` event. */
export interface StepStart {
  taskId: string;
  step: string;
  at: Date;
}

/** The machines tasks run on, when each has its own. For people to look at; nothing depends on it. */
export interface RunnerRegistry {
  /** The dispatcher started a runner for a task. */
  runnerStarted(id: string, taskId: string): Promise<void>;
  reportRunner(report: RunnerReport): Promise<void>;
  /** Those that have not ended, and the last ones that have, newest first. */
  listRunners(): Promise<RunnerRecord[]>;
  /** Every runner there has been, newest first, a page at a time. */
  runnerHistory(page: RunnerHistoryPage): Promise<RunnerRecord[]>;
  /** Every runner that worked on a task: started for it, or took it from the queue. Newest first. */
  runnersForTask(taskId: string): Promise<RunnerRecord[]>;
  /** One, ended or not. Runners are kept for good; their reports for 30 days. */
  getRunner(id: string): Promise<RunnerRecord | null>;
  /** Every report it made that is still kept, oldest first. */
  runnerSamples(id: string): Promise<RunnerSample[]>;
  /** When each step of these tasks began between `from` and `to` (open: now), oldest first. */
  stepsBetween(taskIds: readonly string[], from: Date, to: Date | null): Promise<StepStart[]>;
  /** The step a task is in, and the last thing its agent did in that step. */
  currentWork(taskId: string): Promise<{ step: string | null; tool: string | null }>;
}
