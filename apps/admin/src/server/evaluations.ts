/**
 * Runs evaluations with auto review on this machine, in a process of its own that goes on for as
 * long as trials wait. In a deployment, the service of auto review does it.
 */

import { fileURLToPath } from "node:url";
import type { Models } from "@af/admin-api";
import { envSchema } from "@af/core";
import { databaseEnv, Process, sourceOf, type ProcessOptions } from "./process";
import type { Settings } from "./settings";
import { Worker } from "./worker";

const folder = fileURLToPath(new URL("../../../auto-review", import.meta.url));

const modelSettings = envSchema.pick({ AF_AVAILABLE_MODELS: true, AF_AUTHOR_MODEL: true });

export class Evaluations extends Worker {
  constructor(
    settings: Settings,
    { env, command = sourceOf("src/evaluations/main.ts"), cwd = folder }: ProcessOptions,
  ) {
    const { AF_AUTO_REVIEW_DB_SCHEMA } = settings;
    const given = { ...databaseEnv(settings), AF_AUTO_REVIEW_DB_SCHEMA };
    super(new Process(given, { env, command, cwd }), {
      name: "evaluations",
      setting: "AF_AUTO_REVIEW_EVALUATIONS",
      atOnce: 4,
    });
  }

  /** The models that `.env` names now. */
  models(): Models {
    const { AF_AVAILABLE_MODELS: available, AF_AUTHOR_MODEL: author } = modelSettings.parse(
      this.process.settings(),
    );
    return { available, author };
  }
}
