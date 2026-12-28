import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasTestDatabase } from "@af/db/testing";
import { reviewCases } from "@af/review-cases";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ExperimentDetail, Listed, ExperimentRow, Runner } from "@af/admin-api";
import { databaseWith } from "@af/admin-api/testing";
import { Experiments } from "../src/server/experiments";
import { loadSettings } from "../src/server/settings";
import { adminOn } from "./server";

/** The process, which runs this script in place of the experiments. */
function setup(script: string, env: Record<string, string> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "af-experiments-"));
  const said = join(cwd, "said.txt");
  const command = [
    process.execPath,
    "--input-type=module",
    "-e",
    `import { appendFileSync } from "node:fs";
     const say = (text) => appendFileSync(${JSON.stringify(said)}, text + "\\n");
     ${script}`,
  ];
  const settings = loadSettings({ DATABASE_URL: "postgres://af:hidden-password@db/x" });
  const experiments = new Experiments(settings, { env, command, cwd });
  onTestFinished(() => experiments.stop());
  return {
    experiments,
    cwd,
    said: async () => {
      const { readFile } = await import("node:fs/promises");
      return (await readFile(said, "utf8").catch(() => "")).split("\n").filter(Boolean);
    },
    ended: () => expect.poll(() => experiments.look().running, { timeout: 10_000 }).toBe(false),
  };
}

describe("the process that runs experiments on one machine", () => {
  it("writes where this app reads, and runs as many at once as `.env` says now", async () => {
    const { experiments, said, ended, cwd } = setup(
      "const { DATABASE_URL, AF_AUTO_REVIEW_DB_SCHEMA, AF_AUTO_REVIEW_EXPERIMENTS } = process.env;" +
        "say([DATABASE_URL, AF_AUTO_REVIEW_DB_SCHEMA, AF_AUTO_REVIEW_EXPERIMENTS].join(' '));",
    );
    experiments.wake();
    expect(experiments.look()).toEqual({ running: true, atOnce: 4, said: null });
    await ended();
    writeFileSync(join(cwd, ".env"), "AF_AUTO_REVIEW_EXPERIMENTS=2\n");
    expect(experiments.look()).toEqual({ running: false, atOnce: 2, said: null });
    experiments.wake();
    await ended();
    const at = "postgres://af:hidden-password@db/x auto_review";
    expect(await said()).toEqual([`${at} 4`, `${at} 2`]);
  });

  it("starts once more for what was added while it ran", async () => {
    const { experiments, said } = setup('say("one"); setTimeout(() => {}, 200);');
    experiments.wake();
    experiments.wake();
    experiments.wake();
    await expect.poll(said, { timeout: 10_000 }).toEqual(["one", "one"]);
    await expect.poll(() => experiments.look().running).toBe(false);
    expect(await said()).toEqual(["one", "one"]);
  });

  it("does not start again when it was stopped or is broken", async () => {
    const stopped = setup('say("one"); setInterval(() => {}, 1000);');
    stopped.experiments.wake();
    await expect.poll(stopped.said, { timeout: 10_000 }).toEqual(["one"]);
    stopped.experiments.wake();
    await stopped.experiments.stop();
    // Whoever closes the app knows why it ended.
    expect(stopped.experiments.look()).toMatchObject({ running: false, said: null });

    const broken = setup(
      `say("one"); console.log("Going on"); console.error("No answer from " + process.env.DATABASE_URL);
       process.exitCode = 1; setTimeout(() => {}, 100);`,
    );
    broken.experiments.wake();
    broken.experiments.wake();
    await broken.ended();
    expect(broken.experiments.look().said).toEqual(["No answer from [hidden]"]);
    expect(await broken.said()).toEqual(["one"]);
    await expect(broken.experiments.prepare()).rejects.toThrow(
      "The tables for experiments could not be made. No answer from [hidden]",
    );
  });

  it("offers the models that `.env` names now", () => {
    const { experiments, cwd } = setup("");
    expect(experiments.models()).toEqual({ available: [], author: "gemini-3-pro" });
    writeFileSync(join(cwd, ".env"), "AF_AVAILABLE_MODELS=a:one, b:two\nAF_AUTHOR_MODEL=c:three\n");
    expect(experiments.models()).toEqual({ available: ["a:one", "b:two"], author: "c:three" });
  });
});

describe.skipIf(!hasTestDatabase)("experiments on one machine", () => {
  it("make their tables, run, and say what kept them from a result", async () => {
    const { databaseUrl, close } = await databaseWith();
    // Without a key no provider is asked. Nothing of the `.env` on this machine may reach it either.
    const env = {
      ...(process.env as Record<string, string>),
      ANTHROPIC_API_KEY: "",
      AF_MODEL_PROVIDER: "anthropic",
      AF_AVAILABLE_MODELS: "anthropic:one,anthropic:two",
      AF_AUTHOR_MODEL: "anthropic:two",
      AF_AUTO_REVIEW_MODEL: "",
      AF_AUTO_REVIEW_GITLAB: "",
      AF_AUTO_REVIEW_GITHUB: "",
      AF_AUTO_REVIEW_READERS: "",
      AF_AUTO_REVIEW_EXPERIMENTS: "",
    };
    const settings = loadSettings({ DATABASE_URL: databaseUrl, LOG_LEVEL: "silent" });
    const admin = adminOn(databaseUrl, { experiments: new Experiments(settings, { env }) });
    onTestFinished(async () => {
      await admin.close();
      await close();
    });
    const runner = () => admin.get<Runner>("/experiments/runner");
    expect(await runner()).toMatchObject({ state: "ready", works: false, atOnce: 4 });
    const { status, body } = await admin.ask("/experiments", {
      name: "",
      kind: "reviews",
      judge: "anthropic:two",
      repeats: 1,
      tokenLimit: null,
      models: [{ model: "anthropic:one", effort: "low" }],
      cases: [reviewCases()[0]!.id],
    });
    expect([status, body]).toMatchObject([201, {}]);
    const { id } = body as { id: string };
    const detail = () => admin.get<ExperimentDetail>(`/experiments/${id}`);
    await expect
      .poll(async () => (await detail()).state, { timeout: 40_000, interval: 200 })
      .toBe("finished");
    expect(await detail()).toMatchObject({
      startedBy: null,
      used: 0,
      trials: { failed: 1, done: 0 },
      cells: [{ status: "failed", reason: "unknown_model" }],
    });
    // It ends when nothing is left, and starts again for what failed.
    await expect.poll(async () => (await runner()).works, { timeout: 10_000 }).toBe(false);
    expect((await admin.ask(`/experiments/${id}/continue`, { tokenLimit: null })).status).toBe(200);
    expect(await runner()).toMatchObject({ works: true, state: "ready", said: [] });
    expect((await admin.get<Listed<ExperimentRow>>("/experiments")).rows).toMatchObject([
      { id, state: "running", models: [{ model: "anthropic:one", score: null }] },
    ]);
  }, 90_000);
});
