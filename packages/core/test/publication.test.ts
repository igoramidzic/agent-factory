import { expect, it } from "vitest";
import { hostCiPolicy, publicationReady, type PublicationEvidence } from "../src";
const evidence: PublicationEvidence = {
  account: "dev",
  repository: "org/repo",
  identity: "dev",
  tree: "a".repeat(40),
  commit: "b".repeat(40),
  diff: "+ok",
  policy: hostCiPolicy,
  chatChecks: [],
  checks: [],
  reviewer: "",
  review: "skipped",
  findings: [],
  timing: { prepare: 0, verify: 0, review: 0 },
};
it("requires a snapshot of chat checks and never presents local review as host CI", () => {
  expect(publicationReady(evidence)).toBe(true);
  expect(publicationReady({ ...evidence, chatChecks: undefined })).toBe(false);
  expect(publicationReady({ ...evidence, review: "passed" })).toBe(false);
  expect(publicationReady({ ...evidence, findings: ["unresolved"] })).toBe(false);
  expect(
    publicationReady({
      ...evidence,
      checks: [{ command: "test", base: "passed", outcome: "passed" }],
    }),
  ).toBe(false);
});
it("requires successful verification and review on earlier receipts", () => {
  const old = { ...evidence, policy: "legacy", review: "passed" as const, chatChecks: undefined };
  expect(publicationReady(old)).toBe(false);
  for (const outcome of [
    "passed",
    "baseline",
    "regression",
    "partial",
    "infrastructure",
  ] as const) {
    const checks = [{ command: "test", base: "passed" as const, outcome }];
    expect(publicationReady({ ...old, checks })).toBe(outcome === "passed");
    expect(publicationReady({ ...old, checks, review: "blocked" })).toBe(false);
  }
});
