import { describe, expect, it } from "vitest";
import type { ExecResult, Repo, Sandbox } from "../src";
import { planVerification, REPO_CONFIG_FILE, runChecks } from "../src/pipeline/verify";
import { LocalSandboxProvider } from "../src/testing";

/** A checkout with a pnpm project whose own scripts lint and test. */
async function withProject(run: (box: Sandbox) => Promise<void>) {
  const box = await new LocalSandboxProvider().create();
  try {
    await box.writeFile(
      "package.json",
      JSON.stringify({ scripts: { lint: "eslint .", test: "vitest run" } }),
    );
    await box.writeFile("pnpm-lock.yaml", "lockfileVersion: '9.0'");
    await run(box);
  } finally {
    await box.destroy();
  }
}

describe("planVerification", () => {
  it("lets catalog commands override the repository's own file", async () => {
    await withProject(async (box) => {
      await box.writeFile(REPO_CONFIG_FILE, "verify:\n  - 'true'\n");
      const plan = await planVerification(box, { verify: ["make ci"] } as Repo);
      expect(plan.source).toBe("catalog");
      expect(plan.verify).toEqual(["make ci"]);
      expect(plan.setup.at(-1)).toContain("pnpm install --frozen-lockfile");
    });
  });

  it("uses the repository file when the catalog sets nothing", async () => {
    await withProject(async (box) => {
      await box.writeFile(REPO_CONFIG_FILE, "verify:\n  - pnpm run ci\n");
      const plan = await planVerification(box, {} as Repo);
      expect(plan).toMatchObject({ source: "repo-file", verify: ["pnpm run ci"] });
      expect(plan.setup.at(-1)).toContain("pnpm install --frozen-lockfile");
    });
  });

  it("detects the project's checks when the repository file is invalid", async () => {
    await withProject(async (box) => {
      await box.writeFile(REPO_CONFIG_FILE, "verify: 'true'\n");
      const plan = await planVerification(box, {} as Repo);
      expect(plan).toMatchObject({
        source: "detected",
        verify: ["pnpm run lint", "pnpm run test"],
      });
    });
  });
});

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
