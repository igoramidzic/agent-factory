/** The app as the tests of its server put it together. */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "@af/admin-api";
import { asking } from "@af/admin-api/testing";
import { createApp } from "../src/server/app";
import { Job } from "../src/server/job";
import { loadSettings } from "../src/server/settings";

/** As `main.ts` does it. Its runs do nothing unless a test says what they do. */
export function adminOn(
  databaseUrl: string,
  {
    env = {},
    job: jobEnv = {},
    script = "",
    cwd = mkdtempSync(join(tmpdir(), "af-admin-")),
  }: {
    env?: Record<string, string>;
    /** The settings of the job. */
    job?: Record<string, string>;
    /** What a run executes in place of the job. */
    script?: string;
    /** Where a run starts, and where it looks for `.env`. */
    cwd?: string;
  } = {},
) {
  const settings = loadSettings({ DATABASE_URL: databaseUrl, LOG_LEVEL: "silent", ...env });
  const database = new Database(settings);
  const command = [process.execPath, "--input-type=module", "-e", script];
  const job = new Job(settings, { env: jobEnv, command, cwd });
  const app = createApp({ settings, database, job });
  return {
    ...{ app, database, job, ...asking(app) },
    async close() {
      await app.close();
      await job.stop();
      await database.close();
    },
  };
}
