import { describe, expect, it } from "vitest";
import type { Repo } from "../src/domain";
import {
  AUTHOR_SYSTEM,
  REVIEWER_SYSTEM,
  authorSystem,
  buildAuthorPrompt,
  reviewerSystem,
  type CheckReport,
} from "../src/review/prompts";

const repo: Repo = {
  id: "r1",
  tlaId: "t1",
  tlaKey: "PLT",
  name: "app",
  slug: "acme/app",
  scmProvider: "github",
  description: "",
  aliases: [],
  readOnly: false,
};

function check(partial: Partial<CheckReport> & { command: string }): CheckReport {
  return {
    exitCode: 0,
    passed: true,
    failedOnBase: false,
    timedOut: false,
    outputTail: "",
    ...partial,
  };
}

function prompt(baseline: CheckReport[]): string {
  return buildAuthorPrompt({
    task: "fix the tests",
    repo,
    baseBranch: "main",
    baseSha: "abc123",
    directive: { kind: "initial" },
    verifyCommands: ["pnpm lint", "pnpm test"],
    baseline,
    lastChecks: [],
    open: [],
  });
}

describe("author prompt and the base commit's checks", () => {
  it("shows the output of checks that already fail on the base commit", () => {
    const text = prompt([
      check({ command: "pnpm lint", outputTail: "lint is clean" }),
      check({
        command: "pnpm test",
        passed: false,
        exitCode: 1,
        outputTail: "FAIL src/money.spec.ts > rounds half up",
      }),
    ]);
    expect(text).toContain("- `pnpm test`  (already failing before your change)");
    expect(text).toContain("$ pnpm test  (exit 1 on the base commit)");
    expect(text).toContain("FAIL src/money.spec.ts > rounds half up");
    expect(text).not.toContain("lint is clean");
  });

  it("says nothing extra when every check passes on the base commit", () => {
    const text = prompt([check({ command: "pnpm lint" }), check({ command: "pnpm test" })]);
    expect(text).not.toContain("on the base commit)");
  });

  it("keeps long output within the budget, keeping its end", () => {
    const text = prompt([
      check({
        command: "pnpm test",
        passed: false,
        timedOut: true,
        exitCode: 124,
        outputTail: `${"x".repeat(20_000)}\nTests  3 failed`,
      }),
    ]);
    expect(text).toContain("(timed out on the base commit)");
    expect(text).toContain("Tests  3 failed");
    expect(text.length).toBeLessThan(12_000);
  });
});

describe("system prompts", () => {
  it("are unchanged where the code host opens pull requests", () => {
    expect(authorSystem(true)).toBe(AUTHOR_SYSTEM);
    expect(reviewerSystem(true)).toBe(REVIEWER_SYSTEM);
    expect(AUTHOR_SYSTEM).toContain("opened as a pull request");
  });

  it("speak of a branch where there are no pull requests", () => {
    for (const prompt of [authorSystem(false), reviewerSystem(false)]) {
      expect(prompt).not.toMatch(/pull request/i);
    }
    expect(authorSystem(false)).toContain("pushed as a branch");
    expect(authorSystem(false)).toContain("on the same branch,");
    expect(reviewerSystem(false)).toContain("stop the change from being pushed");
  });
});
