/** Runs the job once and ends. Something else says when: a scheduler, or a person. */

import { IndexStore, migrations } from "@af/codebase-index";
import { loadDotEnvAtStart } from "@af/core";
import {
  createPool,
  letChoose,
  letRead,
  migrate,
  openChoice,
  poolOptions,
} from "@af/db/connection";
import { createModelRegistry } from "@af/models";
import { startTracing } from "@af/tracing";
import { githubRepositories, gitlabRepositories } from "./hosts";
import { runOnce, type Log } from "./run";
import { checkChoice, loadSettings, namedIn } from "./settings";

/** One line of JSON each, as Cloud Logging reads them. */
const log: Log = (severity, message, fields) =>
  void process.stdout.write(JSON.stringify({ severity, message, ...fields }) + "\n");

loadDotEnvAtStart();
const settings = loadSettings();
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());

const pool = createPool(settings.DATABASE_URL, {
  ...poolOptions(settings),
  schema: settings.AF_CODEBASE_INDEX_DB_SCHEMA,
  max: settings.AF_CODEBASE_INDEX_MAX + 2,
});
const tracing = startTracing(settings, "codebase-index", (level, fields, message) =>
  log(level === "warn" ? "WARNING" : "INFO", message, fields),
);
tracing.check();
try {
  const applied = await migrate(pool, migrations);
  if (applied.length) log("INFO", "Applied migrations", { applied });
  await letRead(pool, settings.AF_CODEBASE_INDEX_READERS);
  await letChoose(pool, settings.AF_CODEBASE_INDEX_READERS);
  const choice = await openChoice(pool, namedIn(settings));
  checkChoice(choice, settings);
  const name = settings.AF_CODEBASE_INDEX_MODEL;
  const resetBefore = settings.AF_CODEBASE_INDEX_RESET_BEFORE;
  const done = await runOnce({
    store: new IndexStore(pool),
    hosts: {
      gitlab: gitlabRepositories(
        { url: settings.AF_SCM_GITLAB_URL, token: settings.AF_CODEBASE_INDEX_GITLAB_TOKEN ?? "" },
        choice.gitlab,
      ),
      github: githubRepositories(choice.github),
    },
    atOnce: settings.AF_CODEBASE_INDEX_MAX,
    ...(name && { model: createModelRegistry(settings).languageModel(name) }),
    ...(resetBefore && { resetBefore }),
    log,
    signal: stop.signal,
  });
  if (!done) process.exitCode = 1;
} finally {
  await Promise.all([pool.end(), tracing.stop()]);
}
