/** Starts the job of the index where it is deployed: as a Cloud Run job, with its own account. */

import { Failed, Refused } from "../http";
import type { Database } from "../database";
import { newestRun, runningRun } from "./runs";

/** A run that was asked for here and has not said anything yet. */
export interface StartedRun {
  at: Date;
  /** Who asked for it. */
  by: string;
  /** Whether it resets the index. */
  reset: boolean;
  /** The page of Google Cloud with its log, if that is known. */
  log: string | null;
  /** It should have said something by now. */
  late: boolean;
}

export interface CloudRunJobOptions {
  /** `projects/<project>/locations/<region>/jobs/<name>`. */
  job: string;
  /** The access token of this service's account. */
  token: () => Promise<string>;
  fetch?: typeof globalThis.fetch;
}

/** Starts the job once, with these settings on top of its own. Answers with the page of its log. */
export type StartJob = (settings: Record<string, string>) => Promise<string | null>;

const TIMEOUT_MS = 30_000;
/** Cloud Run gets a container and the job connects to its database within this time. */
const LATE_MS = 3 * 60_000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function cloudRunJob({
  job,
  token,
  fetch = globalThis.fetch,
}: CloudRunJobOptions): StartJob {
  return async (settings) => {
    const env = Object.entries(settings).map(([name, value]) => ({ name, value }));
    let response: Response;
    let text: string;
    try {
      response = await fetch(`https://run.googleapis.com/v2/${job}:run`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${await token()}`,
          "content-type": "application/json",
        },
        // Settings need a right of their own, so that a plain start goes without them.
        body: JSON.stringify(env.length ? { overrides: { containerOverrides: [{ env }] } } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      throw new Failed(
        "Cloud Run could not be asked to start the job. The log of this service says why.",
        `Could not ask Cloud Run to start ${job}: ${messageOf(error)}`,
      );
    }
    if (!response.ok)
      throw new Failed(
        response.status === 403
          ? `This service may not ${env.length ? "reset the index" : "start the job"}. Its account needs the role ${env.length ? "Cloud Run Jobs Executor With Overrides" : "Cloud Run Invoker"} on the job.`
          : response.status === 404
            ? "Cloud Run knows no such job. AF_CODEBASE_INDEX_JOB has to name its project, region and name."
            : `Cloud Run did not start the job (${response.status}). The log of this service says why.`,
        `Cloud Run did not start ${job}: ${response.status} ${text.slice(0, 500)}`,
      );
    return logOf(text);
  };
}

/** The job was started, whatever is in the answer. */
function logOf(text: string): string | null {
  try {
    const { metadata } = JSON.parse(text) as { metadata?: { logUri?: unknown } };
    const log = metadata?.logUri;
    return typeof log === "string" && log.startsWith("https://") ? log : null;
  } catch {
    return null;
  }
}

export class RunStarter {
  private started: (StartedRun & { after: string }) | undefined;
  private asking = false;

  constructor(
    private readonly database: Database,
    private readonly startJob: StartJob,
  ) {}

  /** The run that was asked for here, until it is in the list of runs. */
  async pending(): Promise<StartedRun | null> {
    const { started } = this;
    if (!started) return null;
    const { id } = await newestRun(this.database);
    if (id !== started.after) {
      if (this.started === started) this.started = undefined;
      return null;
    }
    const { after: _, ...run } = started;
    return { ...run, late: Date.now() - run.at.getTime() > LATE_MS };
  }

  /** Another instance of the service may do the same. Then two runs share the work. */
  async start({ by, reset }: Pick<StartedRun, "by" | "reset">): Promise<StartedRun> {
    if (this.asking) throw new Refused("Somebody else is starting a run right now.");
    this.asking = true;
    try {
      const pending = await this.pending();
      if (pending && !pending.late)
        throw new Refused(`${pending.by} has just started a run. Wait until it has ended.`);
      const { id: after, now } = await newestRun(this.database);
      if (after !== NONE && (await this.database.read("index", runningRun)))
        throw new Refused("Another run is in progress. Wait until it has ended.");
      const log = await this.startJob(reset ? resetBefore(now) : {});
      const run = { at: new Date(), by, reset, log, late: false };
      this.started = { ...run, after };
      return run;
    } finally {
      this.asking = false;
    }
  }
}

/** What newestRun says before the first one. */
const NONE = "0";

/**
 * Tells the job to forget what was read before this moment. The database has to say when that is:
 * its clock says when a repository was read.
 */
export const resetBefore = (now: Date) => ({ AF_CODEBASE_INDEX_RESET_BEFORE: now.toISOString() });
