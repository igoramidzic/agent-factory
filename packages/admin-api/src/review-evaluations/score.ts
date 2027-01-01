/**
 * How well a model reviews, from what its trials came to, and how sure that is.
 *
 * The score is the F1 of all planted bugs: missing one and raising a false alarm lower it alike.
 */

import {
  leadBetween,
  partsBy,
  rangeOf,
  type Lead,
  type Parts,
  type Score,
} from "../evaluations/statistics";

/** What one review of a test case came to. */
export interface Outcome {
  caseId: string;
  /** How many bugs its change has. */
  planted: number;
  /** How many of them it reports. Saying one twice earns nothing. */
  found: number;
  /** Findings that are wrong. */
  falseAlarms: number;
}

/** The F1 of the bugs: those found count twice, for they are on both of its sides. */
const partsOf = (outcomes: Outcome[]): Parts =>
  partsBy(
    outcomes,
    ({ caseId }) => caseId,
    ({ found, planted, falseAlarms }) => ({ won: 2 * found, all: found + planted + falseAlarms }),
  );

/** Null: no bug was planted, so there was none to find. */
export const scoreOf = (outcomes: Outcome[]): Score | null =>
  outcomes.some(({ planted }) => planted) ? rangeOf(partsOf(outcomes)) : null;

/** How far the score of one is ahead of that of another. */
export const leadOf = (one: Outcome[], other: Outcome[]): Lead | null =>
  leadBetween(partsOf(one), partsOf(other));
