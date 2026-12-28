/**
 * Runs experiments with auto review on this machine, in a process of its own that goes on for as
 * long as trials wait. In a deployment, the service of auto review does it.
 */

import { fileURLToPath } from "node:url";
import { Failed, type ExperimentWorker, type Models } from "@af/admin-api";
import { envSchema } from "@af/core";
import { databaseEnv, Process, sourceOf, type Env, type ProcessOptions } from "./process";
import type { Settings } from "./settings";

const folder = fileURLToPath(new URL("../../../auto-review", import.meta.url));
/** Unless the settings say otherwise. */
const AT_ONCE = 4;
/** Errors that a person gets to see. The last ones say what ended the process. */
const SAID = 5;

const modelSettings = envSchema.pick({ AF_AVAILABLE_MODELS: true, AF_AUTHOR_MODEL: true });

export class Experiments implements ExperimentWorker {
  private readonly process: Process;
  /** Something was added while it ran, which it may not have seen before its end. */
  private again = false;

  constructor(
    settings: Settings,
    { env, command = sourceOf("src/experiments/main.ts"), cwd = folder }: ProcessOptions,
  ) {
    const { AF_AUTO_REVIEW_DB_SCHEMA } = settings;
    const given = { ...databaseEnv(settings), AF_AUTO_REVIEW_DB_SCHEMA };
    this.process = new Process(given, { env, command, cwd });
  }

  /** The models that `.env` names now. */
  models(): Models {
    const given = Object.entries(this.process.settings()).filter(([, value]) => value);
    const { AF_AVAILABLE_MODELS: available, AF_AUTHOR_MODEL: author } = modelSettings.parse(
      Object.fromEntries(given),
    );
    return { available, author };
  }

  look() {
    const { state, exitCode, stopped, lines } = this.process.look();
    const broke = state === "ended" && exitCode !== 0 && !stopped;
    return {
      ...{ running: this.process.running, atOnce: atOnce(this.process.settings()) },
      said: broke
        ? lines
            .filter(({ severity }) => severity === "ERROR")
            .slice(-SAID)
            .map(({ message }) => message)
        : null,
    };
  }

  /** With nothing to run, the process only makes the tables. */
  async prepare(): Promise<void> {
    this.wake();
    await this.process.ended;
    const { said } = this.look();
    if (said)
      throw new Failed(
        `The tables for experiments could not be made. ${said.at(-1) ?? ""}`.trim(),
        said.join("\n"),
      );
  }

  wake(): void {
    if (this.process.running) {
      this.again = true;
      return;
    }
    this.again = false;
    this.process.start({ AF_AUTO_REVIEW_EXPERIMENTS: String(atOnce(this.process.settings())) });
    void this.process.ended.then(() => {
      const { said } = this.look();
      if (this.again && !said && !this.process.look().stopped) this.wake();
    });
  }

  /** Its trials wait for the next time. */
  stop(): Promise<void> {
    return this.process.stop();
  }
}

const atOnce = ({ AF_AUTO_REVIEW_EXPERIMENTS }: Env) =>
  Number(AF_AUTO_REVIEW_EXPERIMENTS) || AT_ONCE;
