/** Opens the pages of auto review's evaluator, for tests. */

import { screen } from "@testing-library/react";
import { runner, setup, versions } from "./review-answers";
import { open } from "./open";

/** The runner is ready, unless a test says more. */
export const visit = (at: string, more: Parameters<typeof open>[1] = {}) =>
  open(at, {
    "/evaluations/runner": runner(),
    "/evaluations/setup": setup(),
    "/evaluations/versions": versions,
    ...more,
  });

export const RESULTS = "What it caught and what it missed";
export const button = (name: string | RegExp) => screen.getByRole("button", { name });
