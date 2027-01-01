/**
 * Works off the evaluations that wait, and ends. The admin app starts it on one machine, where the
 * service need not run. In a deployment the service does this itself.
 *
 * With `--tell` it only writes down which model reviews now and what that is told, into tables that
 * are there. Nothing that waits starts to run.
 */

import { loadDotEnvAtStart, workOff } from "@af/core";
import { CLAUDE_CODE } from "@af/core/model-name";
import { createModelRegistry } from "@af/models";
import { createClaudeCode } from "@af/models/claude-code";
import { reviewCases } from "@af/review-cases";
import { startTracing } from "@af/tracing";
import { z } from "zod";
import { openDatabase } from "../database";
import { readSettings, reviewModel } from "../settings";
import { startEvaluations, type EvaluationsInput } from "./run";
import { TrialStore } from "./store";

/** One line of JSON each, as the admin app reads them. */
const write = (severity: "INFO" | "WARNING" | "ERROR", message: string, fields: object = {}) =>
  void process.stdout.write(JSON.stringify({ severity, message, ...fields }) + "\n");
const log: EvaluationsInput["log"] = (level, fields, message) =>
  write(level === "warn" ? "WARNING" : "INFO", message, fields);

async function main(stopped: AbortSignal) {
  loadDotEnvAtStart();
  const settings = readSettings();
  const { pool, prepare } = openDatabase(settings);
  const store = new TrialStore(pool);
  const [model, effort] = [reviewModel(settings), settings.AF_MODEL_EFFORT];
  // Whether the service runs some, it says itself, if it is there.
  const tell = () => store.tell({ model, effort, evaluations: 0 });
  if (process.argv.includes("--tell")) return tell().finally(() => pool.end());
  const tracing = startTracing(settings, "auto-review", log);
  tracing.check();
  const claude = createClaudeCode();
  try {
    await prepare();
    await tell();
    // Without the setting the service runs none. This process is there for nothing else.
    const atOnce = settings.AF_AUTO_REVIEW_EVALUATIONS || 1;
    const models = createModelRegistry(settings);
    log("info", { atOnce }, "Running evaluations");
    const trials = startEvaluations({
      store,
      cases: reviewCases(),
      // Only here: a service must not work on the plan of a person.
      model: (name) =>
        name.startsWith(CLAUDE_CODE)
          ? claude.languageModel(name.slice(CLAUDE_CODE.length))
          : models.languageModel(name),
      atOnce,
      scarce: { prefix: CLAUDE_CODE, atOnce: settings.AF_CLAUDE_CODE_MAX },
      log,
    });
    await workOff(trials, { open: () => store.open(), stopped });
    log("info", {}, stopped.aborted ? "Stopped" : "Nothing is left to run");
  } finally {
    claude.stop();
    await Promise.all([pool.end(), tracing.stop()]);
  }
}

const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
try {
  await main(stop.signal);
} catch (error) {
  write("ERROR", error instanceof z.ZodError ? z.prettifyError(error) : String(error));
  process.exitCode = 1;
}
