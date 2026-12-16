import { expect, it } from "vitest";
import { requestedBaseBranch } from "../src/pipeline/base-branch";

it.each([
  "Branch off of the feature/Cart branch.",
  "Create a branch from origin/feature/Cart, then add payments.",
  "Start from feature/Cart.",
  "Base this on `feature/Cart`.",
  "Open a merge request against 'feature/Cart'.",
  "Branch from feature/Cart and open a PR into feature/Cart.",
])("recognizes a named base in %s", (text) => {
  expect(requestedBaseBranch(text)).toBe("feature/Cart");
});

it.each(["Branch from PR #42", "Don't branch off main", "Branch from that feature branch"])(
  "requests clarification for %s",
  (text) => {
    expect(requestedBaseBranch(text)).toBeNull();
  },
);

it.each(["Compare with feature/Cart", "Start from scratch", "Base this on the existing tests"])(
  "ignores unrelated instructions in %s",
  (text) => {
    expect(requestedBaseBranch(text)).toBeUndefined();
  },
);
