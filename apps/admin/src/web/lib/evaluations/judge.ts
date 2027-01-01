/** What both reports say of the grades that people looked over, to see how far the judge is right. */

import type { Report } from "@af/admin-api";
import { count, formatNumber } from "../format";

/** `size`: how many were picked at random. `of`: how many of these somebody has checked. */
type Sample = Report["judge"]["sample"];

export const agreedWith = (sample: Sample) =>
  `People agreed with ${formatNumber(sample.count)} of ${count(sample.of, "grade")}`;

/** In a few words, for whoever does not open it. */
export const briefOfChecks = (sample: Sample) =>
  sample.of ? agreedWith(sample) : "Nobody has checked its grades yet";

/** `none`: what to say where there is nothing to check. */
export const checksIn = (sample: Sample, none: string) =>
  !sample.size
    ? none
    : sample.of
      ? `People checked ${formatNumber(sample.of)} of ${count(sample.size, "grade")} that were picked at random, and agreed with ${formatNumber(sample.count)} of them.`
      : "Nobody has checked its grades by hand yet.";
