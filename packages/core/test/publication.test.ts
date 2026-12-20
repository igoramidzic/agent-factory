import { expect, it } from "vitest";
import { publicationChecks, type CheckReport } from "../src";
function run(outputTail: string, exitCode = 0, timedOut = false): CheckReport {
  return {
    command: "npm test",
    passed: !timedOut && exitCode === 0,
    exitCode,
    timedOut,
    outputTail,
    failedOnBase: false,
  };
}
it("requires complete verification evidence and classifies failures against the baseline", () => {
  const ok = run("Tests 2 passed, 0 skipped");
  const failure = run("failed", 1);
  const node = run("ℹ tests 2\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0");
  for (const [base, attempt, outcome] of [
    [ok, ok, "passed"],
    [node, node, "passed"],
    [ok, run("pass 2\ncancelled 1"), "partial"],
    [ok, run("pass 2\nskipped 1"), "partial"],
    [
      run("Test Files 1 passed\nTests 8 passed"),
      run("Test Files 1 passed\nTests 4 passed"),
      "partial",
    ],
    [run("test result: ok. 0 passed"), run("test result: ok. 0 passed"), "partial"],
    [run("ok setup"), run("ok setup"), "partial"],
    [ok, run(""), "partial"],
    [ok, run("0 tests"), "partial"],
    [ok, run("1 passed"), "partial"],
    [ok, run("[...]\n2 passed"), "partial"],
    [ok, { ...run(""), command: "true" }, "partial"],
    [ok, run("Tests 1 passed 1 skipped"), "partial"],
    [failure, failure, "baseline"],
    [ok, failure, "regression"],
    [ok, run("command not found", 127), "infrastructure"],
    [run("", 0, true), ok, "infrastructure"],
    [run("no tests"), failure, "partial"],
    [ok, run("1 passed", 0, true), "infrastructure"],
  ] as const)
    expect(publicationChecks([base], [attempt])[0]?.outcome).toBe(outcome);
});
