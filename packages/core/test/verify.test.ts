import { describe, expect, it, vi } from "vitest";
import type { ExecResult, Sandbox } from "../src";
import { runChecks } from "../src/pipeline/verify";

/** A sandbox whose commands take a while and fail when `fails` says so. */
function fakeSandbox(fails: (command: string, running: number) => boolean) {
  const calls: string[] = [];
  let running = 0;
  let mostAtOnce = 0;
  const sandbox = {
    id: "fake",
    workdir: "/workspace",
    async exec(command: string): Promise<ExecResult> {
      calls.push(command);
      running++;
      mostAtOnce = Math.max(mostAtOnce, running);
      const failed = fails(command, running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running--;
      return { exitCode: failed ? 1 : 0, stdout: "", stderr: "", timedOut: false };
    },
  } as unknown as Sandbox;
  return { sandbox, calls, mostAtOnce: () => mostAtOnce };
}

describe("runChecks", () => {
  it("fails a timed-out check even when the command exits with code zero", async () => {
    const { sandbox } = fakeSandbox(() => false);
    vi.spyOn(sandbox, "exec").mockResolvedValue({
      exitCode: 0,
      timedOut: true,
      stdout: "",
      stderr: "",
    });

    const [report] = await runChecks(sandbox, ["test"], null, 1000);

    expect(report).toMatchObject({ passed: false, timedOut: true, failedOnBase: false });
  });

  it("runs one check after another unless asked otherwise", async () => {
    const fake = fakeSandbox(() => false);
    const reports = await runChecks(fake.sandbox, ["lint", "test"], null, 1000);
    expect(reports.map((report) => report.passed)).toEqual([true, true]);
    expect(fake.mostAtOnce()).toBe(1);
  });

  it("runs the checks at the same time and reports them in order", async () => {
    const fake = fakeSandbox(() => false);
    const reports = await runChecks(fake.sandbox, ["lint", "typecheck", "test"], null, 1000, {
      parallel: true,
    });
    expect(reports.map((report) => report.command)).toEqual(["lint", "typecheck", "test"]);
    expect(fake.mostAtOnce()).toBe(3);
    expect(fake.calls).toHaveLength(3);
  });

  it("runs a check again alone before its failure counts", async () => {
    // "test" needs what "build" makes: it fails only while something else runs.
    const fake = fakeSandbox((command, running) => command === "test" && running > 1);
    const reports = await runChecks(fake.sandbox, ["build", "test"], null, 1000, {
      parallel: true,
    });
    expect(reports.map((report) => report.passed)).toEqual([true, true]);
    expect(fake.calls).toEqual(["build", "test", "test"]);
  });

  it("keeps a failure that also happens alone, marked against the base commit", async () => {
    const fake = fakeSandbox((command) => command === "lint");
    const base = [
      {
        command: "lint",
        exitCode: 1,
        passed: false,
        failedOnBase: false,
        timedOut: false,
        outputTail: "",
      },
    ];
    const reports = await runChecks(fake.sandbox, ["lint", "test"], base, 1000, { parallel: true });
    expect(reports[0]).toMatchObject({ command: "lint", passed: false, failedOnBase: true });
    expect(reports[1]).toMatchObject({ command: "test", passed: true });
  });
});
