/** The app as the tests of its server put it together. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "@af/admin-api";
import { asking } from "@af/admin-api/testing";
import { onTestFinished } from "vitest";
import { createApp } from "../src/server/app";
import { ChatChecks } from "../src/server/chat-checks";
import { Experiments } from "../src/server/experiments";
import { Job } from "../src/server/job";
import { loadSettings } from "../src/server/settings";

/** An empty folder for one test. */
export function emptyFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "af-admin-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** As `main.ts` does it. What it starts does nothing unless a test says what that does. */
export function adminOn(
  databaseUrl: string,
  {
    env = {},
    job: jobEnv = {},
    script = "",
    cwd = tmpdir(),
    experiments: runner,
    checks: holder,
  }: {
    env?: Record<string, string>;
    /** The settings of the job, and of the processes for experiments and test chats. */
    job?: Record<string, string>;
    /** What is executed in place of each. */
    script?: string;
    /** Where that starts, and where it looks for `.env`. */
    cwd?: string;
    /** Takes the place of the process for experiments. */
    experiments?: Experiments;
    /** Takes the place of the process for test chats. */
    checks?: ChatChecks;
  } = {},
) {
  const settings = loadSettings({ DATABASE_URL: databaseUrl, LOG_LEVEL: "silent", ...env });
  const database = new Database(settings);
  const command = [process.execPath, "--input-type=module", "-e", script];
  const job = new Job(settings, { env: jobEnv, command, cwd });
  const experiments = runner ?? new Experiments(settings, { env: jobEnv, command, cwd });
  const checks = holder ?? new ChatChecks(settings, { env: jobEnv, command, cwd });
  const app = createApp({ settings, database, job, experiments, checks });
  return {
    app,
    database,
    job,
    experiments,
    checks,
    ...asking(app),
    async close() {
      await app.close();
      await Promise.all([job.stop(), experiments.stop(), checks.stop()]);
      await database.close();
    },
  };
}
