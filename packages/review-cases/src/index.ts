/**
 * Pull requests to test a reviewer with. What is wrong in each is known, so that its findings can be
 * graded.
 */

import type { ReviewCase } from "./cases";
import { sizeCases } from "./sizes";
import { casesIn, readSources } from "./sources";

export * from "./cases";
export type { Files } from "./bundle";
export { changesOf, linesOf } from "./change";
export { repositoryOf } from "./repository";

let all: ReviewCase[] | undefined;

/** All of them, those that only differ in their size last. They are read once. */
export function reviewCases(): ReviewCase[] {
  if (!all) {
    const sources = readSources();
    all = [...sources.flatMap(casesIn), ...sizeCases(sources)];
  }
  return all;
}
