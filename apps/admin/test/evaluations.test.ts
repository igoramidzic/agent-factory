import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { hasTestDatabase } from "@af/db/testing";
import { reviewCases } from "@af/review-cases";
import { describe, expect, it, onTestFinished } from "vitest";
import type {
  EvaluationDetail,
  EvaluationList,
  InstructionsVersion,
  Runner,
  Setup,
} from "@af/admin-api";
import { databaseWith } from "@af/admin-api/testing";
import { Evaluations } from "../src/server/evaluations";
import { loadSettings } from "../src/server/settings";
import { adminOn, emptyFolder } from "./server";

/** The process, which runs this script in place of the evaluations. */
function setup(script: string, patience?: number) {
  const cwd = emptyFolder();
  const said = join(cwd, "said.txt");
  const command = [
    process.execPath,
    "--input-type=module",
    "-e",
    `import { appendFileSync } from "node:fs";
     const say = (text) => appendFileSync(${JSON.stringify(said)}, text + "\\n");
     ${script}`,
    // What follows is for the script.
    "--",
  ];
  const settings = loadSettings({ DATABASE_URL: "postgres://af:hidden-password@db/x" });
  const evaluations = new Evaluations(settings, { env: {}, command, cwd }, patience);
  onTestFinished(() => evaluations.stop());
  return {
    evaluations,
    cwd,
    said: async () => (await readFile(said, "utf8").catch(() => "")).split("\n").filter(Boolean),
    ended: () => expect.poll(() => evaluations.look().running, { timeout: 10_000 }).toBe(false),
  };
}

describe("the process that runs evaluations on one machine", () => {
  it("writes where this app reads, and runs as many at once as `.env` says now", async () => {
    const { evaluations, said, ended, cwd } = setup(
      "const { DATABASE_URL, AF_AUTO_REVIEW_DB_SCHEMA, AF_AUTO_REVIEW_EVALUATIONS } = process.env;" +
        "say([DATABASE_URL, AF_AUTO_REVIEW_DB_SCHEMA, AF_AUTO_REVIEW_EVALUATIONS].join(' '));",
    );
    evaluations.wake();
    expect(evaluations.look()).toEqual({ running: true, atOnce: 32, said: null });
    await ended();
    writeFileSync(join(cwd, ".env"), "AF_AUTO_REVIEW_EVALUATIONS=2\n");
    expect(evaluations.look()).toEqual({ running: false, atOnce: 2, said: null });
    evaluations.wake();
    await ended();
    const at = "postgres://af:hidden-password@db/x auto_review";
    expect(await said()).toEqual([`${at} 32`, `${at} 2`]);
  });

  it("starts once more for what was added while it ran", async () => {
    const { evaluations, said } = setup('say("one"); setTimeout(() => {}, 200);');
    evaluations.wake();
    evaluations.wake();
    evaluations.wake();
    await expect.poll(said, { timeout: 10_000 }).toEqual(["one", "one"]);
    await expect.poll(() => evaluations.look().running).toBe(false);
    expect(await said()).toEqual(["one", "one"]);
  });

  it("does not start again when it was stopped or is broken", async () => {
    const stopped = setup('say("one"); setInterval(() => {}, 1000);');
    stopped.evaluations.wake();
    await expect.poll(stopped.said, { timeout: 10_000 }).toEqual(["one"]);
    stopped.evaluations.wake();
    await stopped.evaluations.stop();
    // Whoever closes the app knows why it ended.
    expect(stopped.evaluations.look()).toMatchObject({ running: false, said: null });

    const broken = setup(
      `say("one"); console.log("Going on"); console.error("No answer from " + process.env.DATABASE_URL);
       process.exitCode = 1; setTimeout(() => {}, 100);`,
    );
    broken.evaluations.wake();
    broken.evaluations.wake();
    await broken.ended();
    expect(broken.evaluations.look().said).toEqual(["No answer from [hidden]"]);
    expect(await broken.said()).toEqual(["one"]);
    await expect(broken.evaluations.prepare()).rejects.toThrow(
      "The tables for evaluations could not be made. No answer from [hidden]",
    );
  });

  it("has auto review say what it uses, whatever the other process does", async () => {
    const { evaluations, said } = setup(
      `if (process.argv.includes("--tell")) setTimeout(() => say("told"), 200);
       else { say("runs"); setInterval(() => {}, 1000); }`,
    );
    evaluations.wake();
    await expect.poll(said, { timeout: 10_000 }).toEqual(["runs"]);
    // Two pages at once wait for the same answer.
    await Promise.all([evaluations.tell(), evaluations.tell()]);
    expect(await said()).toEqual(["runs", "told"]);
    expect(evaluations.look()).toMatchObject({ running: true, said: null });

    // A page can do without. It says itself what is wrong with the tables.
    const broken = setup("throw new Error('There are no tables');");
    await broken.evaluations.tell();
    expect(broken.evaluations.look()).toMatchObject({ running: false, said: null });
    const slow = setup("setInterval(() => {}, 1000);", 50);
    const asked = Date.now();
    await slow.evaluations.tell();
    expect(Date.now() - asked).toBeLessThan(2000);
  });

  it("offers the models that `.env` names now", () => {
    const { evaluations, cwd } = setup("");
    expect(evaluations.models()).toEqual({ available: [], author: "gemini-3-pro" });
    writeFileSync(join(cwd, ".env"), "AF_AVAILABLE_MODELS=a:one, b:two\nAF_AUTHOR_MODEL=c:three\n");
    expect(evaluations.models()).toEqual({ available: ["a:one", "b:two"], author: "c:three" });
    writeFileSync(
      join(cwd, ".env"),
      "AF_AVAILABLE_MODELS=a:one\nAF_CLAUDE_CODE_MODELS=two, three\n",
    );
    expect(evaluations.models().available).toEqual([
      "a:one",
      "claude-code:two",
      "claude-code:three",
    ]);
  });
});

describe.skipIf(!hasTestDatabase)("evaluations on one machine", () => {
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
      AF_AUTO_REVIEW_EVALUATIONS: "",
    };
    const settings = loadSettings({ DATABASE_URL: databaseUrl, LOG_LEVEL: "silent" });
    const admin = adminOn(databaseUrl, { evaluations: new Evaluations(settings, { env }) });
    onTestFinished(async () => {
      await admin.close();
      await close();
    });
    const runner = () => admin.get<Runner>("/evaluations/runner");
    expect(await runner()).toMatchObject({ state: "ready", works: false, atOnce: 32 });
    const { status, body } = await admin.ask("/evaluations", {
      name: "",
      kind: "reviews",
      judge: "anthropic:two",
      repeats: 1,
      tokenLimit: null,
      model: "anthropic:one",
      effort: "low",
      cases: [reviewCases()[0]!.id],
    });
    expect([status, body]).toMatchObject([201, {}]);
    const { id } = body as { id: string };
    const detail = () => admin.get<EvaluationDetail>(`/evaluations/${id}`);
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
    // The pages know what the next one would try. This one came to nothing, so it does not count.
    const { inUse, instructions } = await admin.get<Setup>("/evaluations/setup");
    expect(inUse).toEqual({ model: "anthropic:two", effort: "medium" });
    expect(instructions).toMatchObject({ evaluations: 0 });
    const versions = await admin.get<InstructionsVersion[]>("/evaluations/instructions");
    expect(versions.map(({ inUse, lost }) => [inUse, lost])).toEqual(Array(2).fill([true, false]));
    expect(versions.map(({ version }) => version)).toContain(instructions!.version);
    expect((await admin.ask(`/evaluations/${id}/continue`, { tokenLimit: null })).status).toBe(200);
    expect(await runner()).toMatchObject({ works: true, state: "ready", said: [] });
    expect((await admin.get<EvaluationList>("/evaluations")).active).toMatchObject([
      { id, state: "running", model: "anthropic:one", score: null },
    ]);
  }, 90_000);
});
