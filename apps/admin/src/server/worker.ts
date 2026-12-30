/** A process of this machine that works off what waits in the database, and ends when nothing does. */

import { Failed, type EvaluationWorker } from "@af/admin-api";
import type { Env, Process } from "./process";

/** Errors that a person gets to see. The last ones say what ended the process. */
const SAID = 5;

export class Worker implements EvaluationWorker {
  /** Something was added while it ran, which it may not have seen before its end. */
  private again = false;

  constructor(
    protected readonly process: Process,
    private readonly work: {
      /** What it does, as in "The tables for evaluations". */
      name: string;
      /** The setting for how much it does at once, and what counts without it. */
      setting: string;
      atOnce: number;
    },
  ) {}

  look() {
    const { state, exitCode, stopped, lines } = this.process.look();
    const broke = state === "ended" && exitCode !== 0 && !stopped;
    return {
      running: this.process.running,
      atOnce: this.atOnce(),
      said: broke
        ? lines
            .filter(({ severity }) => severity === "ERROR")
            .slice(-SAID)
            .map(({ message }) => message)
        : null,
    };
  }

  /** With nothing to do, the process only makes the tables. */
  async prepare(): Promise<void> {
    this.wake();
    await this.process.ended;
    const { said } = this.look();
    if (said)
      throw new Failed(
        `The tables for ${this.work.name} could not be made. ${said.at(-1) ?? ""}`.trim(),
        said.join("\n"),
      );
  }

  wake(): void {
    if (this.process.running) {
      this.again = true;
      return;
    }
    this.again = false;
    this.process.start({ [this.work.setting]: String(this.atOnce()) });
    void this.process.ended.then(() => {
      const { said } = this.look();
      if (this.again && !said && !this.process.look().stopped) this.wake();
    });
  }

  /** What is left waits for the next time. */
  stop(): Promise<void> {
    return this.process.stop();
  }

  private atOnce(): number {
    const settings: Env = this.process.settings();
    return Number(settings[this.work.setting]) || this.work.atOnce;
  }
}
