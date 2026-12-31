/**
 * Runs evaluations with auto review on this machine, in a process of its own that goes on for as
 * long as trials wait. In a deployment, the service of auto review does it.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { EvaluationWorker, Models } from "@af/admin-api";
import { envSchema } from "@af/core";
import { CLAUDE_CODE } from "@af/core/model-name";
import { databaseEnv, Process, sourceOf, type ProcessOptions } from "./process";
import type { Settings } from "./settings";
import { Worker } from "./worker";

const folder = fileURLToPath(new URL("../../../auto-review", import.meta.url));

const modelSettings = envSchema
  .pick({ AF_AVAILABLE_MODELS: true, AF_AUTHOR_MODEL: true })
  // Models of the Claude Code on this machine. Nothing but evaluations can use them.
  .extend({ AF_CLAUDE_CODE_MODELS: envSchema.shape.AF_AVAILABLE_MODELS });

export class Evaluations extends Worker implements EvaluationWorker {
  /** Beside the other process, which may run for hours. */
  private readonly teller: Process;

  constructor(
    settings: Settings,
    { env, command = sourceOf("src/evaluations/main.ts"), cwd = folder }: ProcessOptions,
    /** A page does not wait longer than this to be up to date. */
    private readonly patience = 5000,
  ) {
    const { AF_AUTO_REVIEW_DB_SCHEMA } = settings;
    const given = { ...databaseEnv(settings), AF_AUTO_REVIEW_DB_SCHEMA };
    super(new Process(given, { env, command, cwd }), {
      name: "evaluations",
      setting: "AF_AUTO_REVIEW_EVALUATIONS",
      atOnce: 32,
    });
    this.teller = new Process(given, { env, command: [...command, "--tell"], cwd });
  }

  /** Without the tables there is nowhere to write it. The pages say so themselves. */
  async tell(): Promise<void> {
    if (!this.teller.running) this.teller.start();
    const enough = new AbortController();
    const waited = sleep(this.patience, undefined, enough).catch(() => undefined);
    await Promise.race([this.teller.ended, waited]);
    enough.abort();
  }

  override async stop(): Promise<void> {
    await Promise.all([super.stop(), this.teller.stop()]);
  }

  /** The models that `.env` names now. */
  models(): Models {
    const {
      AF_AVAILABLE_MODELS: available,
      AF_CLAUDE_CODE_MODELS: claude,
      AF_AUTHOR_MODEL: author,
    } = modelSettings.parse(this.process.settings());
    return { available: [...available, ...claude.map((name) => CLAUDE_CODE + name)], author };
  }
}
