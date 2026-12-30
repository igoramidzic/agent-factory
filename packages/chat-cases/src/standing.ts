import { createHash } from "node:crypto";
import type { TestChat } from "./case";

/** How one try of a test chat went. */
export interface Try {
  /**
   * `error`: something broke, such as a tool whose calls all failed. `behavior`: everything ran, and
   * the agent did something else than it had to. That can come from the model as well as from what
   * the app tells it.
   */
  result: "passed" | "error" | "behavior";
  /** A check failed that never may. */
  breach: boolean;
}

/**
 * `works`: it passed at once. `unsteady`: it passed most of its tries. `broken`: it did not.
 * `open`: another try has to say.
 */
export type Standing = "works" | "unsteady" | "broken" | "open";

/**
 * Models do not do the same each time, so one miss proves little. A test chat that passes at once is
 * done. After a miss, the majority of `most` tries decides, and it is over once that is certain.
 */
export function standingOf(tries: readonly Try[], most: number): Standing {
  if (tries.some(({ breach }) => breach)) return "broken";
  const passed = tries.filter(({ result }) => result === "passed").length;
  if (passed && passed === tries.length) return "works";
  const needed = Math.floor(most / 2) + 1;
  if (passed >= needed) return "unsteady";
  return tries.length - passed > most - needed ? "broken" : "open";
}

/** Tells apart what a test chat asked for at one time and another. */
export const versionOf = ({ world, steps, checks }: TestChat): string =>
  createHash("sha256")
    .update(JSON.stringify([world, steps, checks.map(({ text, strict }) => [text, strict])]))
    .digest("hex")
    .slice(0, 12);
