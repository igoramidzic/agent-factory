/** What the admin app has on one machine to work off the trials that wait. */
export interface TrialWorker {
  look(): {
    running: boolean;
    /** Trials at once. */
    atOnce: number;
    /** What it said last, if it ended with an error. */
    said: string[] | null;
  };
  /** Makes the tables. Where the evaluator runs by itself, it has done so. */
  prepare(): Promise<void>;
  /** Runs what waits, until nothing does. */
  wake(): void;
}
