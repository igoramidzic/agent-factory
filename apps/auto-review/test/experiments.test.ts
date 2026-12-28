import { setTimeout as sleep } from "node:timers/promises";
import { ScriptedModel, type ScriptedTurn } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { createModelRegistry } from "@af/models";
import { recordTraces } from "@af/tracing/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  knownFindings,
  startExperiments,
  workOff,
  type ExperimentsInput,
} from "../src/experiments/run";
import { TrialStore, type TrialRun } from "../src/experiments/store";
import { reviewDatabase } from "./database";
import { CASE, CLEAN, finding, players, type Script } from "./shop";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

type Trial = { model: string; case: string; status?: string; repeat?: number; effort?: string };
interface Experiment {
  kind?: "reviews" | "judges";
  judge?: string | null;
  limit?: number;
}

async function setup() {
  const { pool, cleanup: drop } = await reviewDatabase();
  cleanup.push(drop);
  const store = new TrialStore(pool);
  /** As the admin app adds one. */
  const add = async (
    trials: Trial[],
    { kind = "reviews", judge = "judge", limit }: Experiment = {},
  ) => {
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO experiments(name,kind,judge,token_limit) VALUES('E',$1,$2,$3) RETURNING id",
      [kind, kind === "judges" ? null : judge, limit ?? null],
    );
    const { id } = rows[0]!;
    for (const [position, trial] of trials.entries())
      await pool.query(
        `INSERT INTO trials(experiment_id,position,model,effort,case_id,repeat)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [id, position, trial.model, trial.effort ?? null, trial.case, trial.repeat ?? 1],
      );
    return id;
  };
  const trials = async () =>
    (
      await pool.query<Record<string, unknown> & { status: string; reason: string | null }>(
        "SELECT * FROM trials ORDER BY experiment_id,position",
      )
    ).rows;
  const findings = async () =>
    (await pool.query<Record<string, unknown>>("SELECT * FROM trial_findings ORDER BY position"))
      .rows;
  const experiment = async () =>
    (
      await pool.query<{ stopped_because: string | null; stopped_at: Date | null }>(
        "SELECT * FROM experiments",
      )
    ).rows[0]!;
  const log = vi.fn();
  const start = (options: Partial<ExperimentsInput> & { script?: Script } = {}) => {
    const { script, ...rest } = options;
    const models = players(script);
    const loop = startExperiments({
      store,
      cases: [CASE, CLEAN],
      atOnce: 2,
      log,
      tickMs: 20,
      model: (name) => models.languageModel(name),
      ...rest,
    });
    cleanup.push(() => loop.stop());
    return { ...loop, models };
  };
  const settled = (...statuses: string[]) =>
    vi.waitFor(async () => expect((await trials()).map(({ status }) => status)).toEqual(statuses), {
      timeout: 5000,
    });
  return { pool, store, add, trials, findings, experiment, start, settled, log };
}

/** A provider that answers each request like this. */
const provider = (status: number, message: string) =>
  createModelRegistry(
    { AF_MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test", GOOGLE_VERTEX_LOCATION: "x" },
    {
      fetch: async () =>
        Response.json({ type: "error", error: { type: "error", message } }, { status }),
    },
  ).languageModel("anthropic:claude");

describe.skipIf(!hasTestDatabase)("experiments", () => {
  it("review each case, and keep what was found with its grades", async () => {
    const { add, start, settled, trials, findings } = await setup();
    await add([
      { model: "one", case: CASE.id, effort: "high" },
      { model: "one", case: CLEAN.id },
    ]);
    const { models } = start({
      script: {
        review: () => [finding("Zero"), finding("Endless", { line: 3 })],
        match: (title) => (title === "Zero" ? ["B1"] : ["C1"]),
      },
    });
    await settled("done", "done");
    const [first, second] = await trials();
    expect(first).toMatchObject({
      reason: null,
      attempts: 1,
      claim: null,
      lease_until: null,
      tested: {
        version: CASE.version,
        lines: { added: 2, removed: 2 },
        size: null,
        bugs: [
          { id: "zero-is-charged", severity: "high", kind: "logic", reach: "change" },
          { id: "charged-twice" },
        ],
      },
      review: {
        overview: "Retries charges.",
        refuted: 0,
        omitted: [],
        shown: 1,
        read: [],
        served: ["one"],
      },
      // Finding and checking are one review. What the judge used stands apart.
      input_tokens: 20,
      cached_tokens: 0,
      output_tokens: 10,
      judge_input_tokens: 10,
      judge_output_tokens: 5,
      lost_tokens: 0,
    });
    expect(first!.reviewer_version).toMatch(/^[0-9a-f]{12}$/);
    expect(first!.judge_version).toMatch(/^[0-9a-f]{12}$/);
    expect(first!.finished_at).toBeInstanceOf(Date);
    const graded = (await findings()).filter(({ trial_id }) => trial_id === first!.id);
    expect(graded).toMatchObject([
      {
        position: 0,
        severity: "high",
        title: "Zero",
        path: "src/pay.ts",
        line: 2,
        fix: "Fix it.",
        verdict: "found",
        bugs: ["zero-is-charged"],
        ruling: null,
      },
      { title: "Endless", line: 3, verdict: "false", bugs: [], because: "It ends after three." },
    ]);
    expect(second!.tested).toMatchObject({ bugs: [] });
    const asked = (tool: string) =>
      models.starts.filter(({ tools }) => tools.some(({ name }) => name === tool));
    expect(asked("submit_review").map(({ model }) => model)).toEqual(["one", "one"]);
    expect(asked("submit_review").map(({ reasoning }) => reasoning)).toContain("high");
    expect(asked("submit_matches").map(({ model }) => model)).toEqual(["judge"]);
  });

  it("need no judge when nothing was found", async () => {
    const { add, start, settled, trials } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    const { models } = start();
    await settled("done");
    expect(models.starts).toHaveLength(1);
    expect((await trials())[0]).toMatchObject({ reason: null, judge_input_tokens: 0 });
  });

  it("have a judge grade findings whose grade is known, without telling it", async () => {
    const { add, start, settled, trials, findings } = await setup();
    await add([{ model: "careful", case: CASE.id }], { kind: "judges" });
    const { models } = start({
      script: { match: (title) => (title.startsWith("pay(0)") ? ["B1"] : []) },
    });
    await settled("done");
    expect(await findings()).toHaveLength(CASE.labelled.length);
    const byTitle = new Map((await findings()).map((row) => [row.title, row]));
    expect(byTitle.get("pay(0) reaches the provider")).toMatchObject({
      known: { bug: "zero-is-charged", because: null },
      verdict: "found",
      bugs: ["zero-is-charged"],
      severity: null,
      fix: null,
    });
    expect(byTitle.get("retry is not defined")).toMatchObject({
      known: { bug: null, because: "It is a global." },
      verdict: "false",
    });
    // It is the model that the trial is about, so its tokens are the trial's own.
    expect((await trials())[0]).toMatchObject({
      input_tokens: 30,
      output_tokens: 15,
      judge_input_tokens: 0,
      reviewer_version: null,
      review: { served: ["careful"] },
    });
    expect(JSON.stringify(models.requests)).not.toContain("It is a global.");
  });

  it("count it against a model when it comes to no result by itself", async () => {
    const { add, start, settled, trials } = await setup();
    await add([{ model: "silent", case: CASE.id }]);
    const silent = new ScriptedModel(() =>
      Array<ScriptedTurn>(8).fill([{ text: "Looks good to me." }]),
    );
    start({ model: (name) => silent.languageModel(name) });
    await settled("done");
    const [trial] = await trials();
    expect(trial).toMatchObject({ reason: "invalid", tested: { version: CASE.version } });
    expect(trial!.input_tokens).toBeGreaterThan(0);
    expect(trial!.reviewer_version).toMatch(/^[0-9a-f]{12}$/);
  });

  it("wait when the account may not go on, and lose nothing", async () => {
    const { add, start, settled, trials, experiment, log, pool } = await setup();
    await add([
      { model: "one", case: CASE.id },
      { model: "one", case: CLEAN.id },
    ]);
    const said = "You have reached your specified API usage limits. Account 12345.";
    const limited = start({ model: () => provider(400, said) });
    await vi.waitFor(async () =>
      expect(await experiment()).toMatchObject({ stopped_because: "limit" }),
    );
    await limited.stop();
    for (const trial of await trials())
      expect(trial).toMatchObject({ status: "queued", attempts: 0, claim: null });
    expect((await trials())[0]!.reason).toBe("provider");
    // A provider's own words can hold parts of the request.
    expect(JSON.stringify(log.mock.calls)).not.toContain("12345");

    await pool.query("UPDATE experiments SET stopped_at=NULL,stopped_because=NULL");
    start();
    await settled("done", "done");
  });

  it("tell a key that is refused and a model that is not there from a bad review", async () => {
    const { add, start, settled, trials, experiment, pool } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    const refused = start({ model: () => provider(401, "invalid x-api-key") });
    await vi.waitFor(async () =>
      expect(await experiment()).toMatchObject({ stopped_because: "key" }),
    );
    await refused.stop();
    await pool.query("UPDATE experiments SET stopped_at=NULL,stopped_because=NULL");
    const unknown = start({ model: () => provider(404, "model: nope") });
    await settled("failed");
    await unknown.stop();
    expect((await trials())[0]).toMatchObject({ reason: "unknown_model", attempts: 1 });
    expect((await experiment()).stopped_at).toBeNull();

    // Nor can one be asked whose provider has no key here.
    await pool.query("UPDATE trials SET status='queued',attempts=0");
    start({
      model: () => {
        throw new Error("Model provider needs a key.");
      },
    });
    await settled("failed");
    expect((await trials())[0]).toMatchObject({ reason: "unknown_model" });
  });

  it("are experiments in Braintrust too, one for each contender", async () => {
    const traces = await recordTraces("auto-review", true);
    cleanup.push(() => traces.close());
    const { add, start, settled } = await setup();
    const id = await add([
      { model: "one", case: CASE.id, effort: "high" },
      { model: "one", case: CLEAN.id, effort: "high" },
      { model: "two", case: CLEAN.id },
      { model: "silent", case: CASE.id },
    ]);
    const script = {
      review: (model: string) => (model === "one" ? [finding("Zero"), finding("Endless")] : []),
      match: (title: string) => (title === "Zero" ? ["B1"] : ["C1"]),
    };
    const playing = players(script);
    const quiet = new ScriptedModel(() => Array<ScriptedTurn>(8).fill([{ text: "All good." }]));
    start({ model: (name) => (name === "silent" ? quiet : playing).languageModel(name) });
    await settled("done", "done", "done", "done");

    const named = (contender: string) => `E ${id.slice(0, 8)}: ${contender}`;
    const [bugs] = await traces.named(CASE.id, named("one (high)"));
    expect(traces.experiments().sort()).toEqual(["one (high)", "silent", "two"].map(named).sort());
    expect(bugs).toMatchObject({
      // One of two bugs, and one false alarm.
      scores: { Score: 0.5, "Bugs found": 0.5, "Findings right": 0.5 },
      expected: CASE.bugs.map(({ title }) => title),
      output: [
        { title: "Zero", verdict: "found" },
        { title: "Endless", verdict: "false" },
      ],
      metadata: { kind: "reviews", model: "one", effort: "high", judge: "judge", planted: 2 },
      metrics: { bugs_found: 1, false_alarms: 1 },
    });
    const [clean] = await traces.named(CLEAN.id, named("one (high)"));
    expect(clean!.scores).toEqual({ Score: 0, "Bugs found": null, "Findings right": 0 });
    const [right] = await traces.named(CLEAN.id, named("two"));
    expect(right!.scores).toEqual({ Score: 1, "Bugs found": null, "Findings right": null });
    expect(await traces.named(CASE.id, named("silent"))).toMatchObject([
      { error: "no_result_invalid", scores: { Score: 0, "Bugs found": 0 } },
    ]);
    // Real reviews are elsewhere.
    expect(traces.rows()).toEqual([]);
    expect(await traces.named("Grade the findings", named("one (high)"))).toHaveLength(2);
  });

  it("score a judge in Braintrust by the grades that are known", async () => {
    const traces = await recordTraces("auto-review");
    cleanup.push(() => traces.close());
    const { add, start, settled } = await setup();
    const id = await add([{ model: "careful", case: CASE.id }], { kind: "judges" });
    start({ script: { match: () => ["B1"] } });
    await settled("done");
    const [trial] = await traces.named(CASE.id, `E ${id.slice(0, 8)}: careful`);
    const known = knownFindings(CASE).flat();
    const right = known.filter((entry) => entry.known.bug === CASE.bugs[0]!.id).length;
    expect(right).toBeGreaterThan(0);
    expect(trial!.scores!["Grades right"]).toBeCloseTo(right / known.length);
    expect(trial).not.toHaveProperty("expected");
  });

  it("leave a provider's failure without a score in Braintrust", async () => {
    const traces = await recordTraces("auto-review");
    cleanup.push(() => traces.close());
    const { add, start, trials } = await setup();
    const id = await add([{ model: "one", case: CASE.id }]);
    start({ model: () => provider(422, "no") });
    await vi.waitFor(async () => expect((await trials())[0]).toMatchObject({ attempts: 1 }));
    await vi.waitFor(async () => {
      const [trial] = await traces.named(CASE.id, `E ${id.slice(0, 8)}: one`);
      expect(trial).toMatchObject({ error: "rejected" });
      expect(trial).not.toHaveProperty("scores");
    });
  });

  it("try again later when a provider does not answer, up to four times", async () => {
    const { add, start, settled, trials, pool } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    start({ model: () => provider(422, "no") });
    for (const attempts of [1, 2, 3]) {
      await vi.waitFor(async () =>
        expect((await trials())[0]).toMatchObject({ status: "queued", attempts }),
      );
      const { due_at } = (await trials())[0]! as unknown as { due_at: Date };
      expect((due_at.getTime() - Date.now()) / 1000).toBeGreaterThan(10 * 4 ** (attempts - 1));
      await pool.query("UPDATE trials SET due_at=now()");
    }
    await settled("failed");
    expect((await trials())[0]).toMatchObject({ reason: "provider", attempts: 4 });
  });

  it("keep a review when only its judge fails, and have it graded later", async () => {
    const { add, start, settled, trials, findings, pool } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    const script = { review: () => [finding("Zero")], match: () => ["B1"] };
    const reviewer = players(script);
    const first = start({
      model: (name) => (name === "judge" ? provider(422, "no") : reviewer.languageModel(name)),
    });
    await vi.waitFor(async () =>
      expect((await trials())[0]).toMatchObject({ status: "queued", reason: "provider" }),
    );
    await first.stop();
    expect(await findings()).toMatchObject([{ title: "Zero", verdict: null }]);

    await pool.query("UPDATE trials SET due_at=now()");
    const { models } = start({ script });
    await settled("done");
    expect(models.starts.map(({ model }) => model)).toEqual(["judge"]);
    expect(await findings()).toMatchObject([{ verdict: "found" }]);
    expect((await trials())[0]).toMatchObject({ reason: null, input_tokens: 20 });
  });

  it("review again when the case changed before its review was graded", async () => {
    const { add, start, settled, trials, findings, pool } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    const reviewer = players({ review: () => [finding("Old"), finding("Older")] });
    const first = start({
      model: (name) => (name === "judge" ? provider(422, "no") : reviewer.languageModel(name)),
    });
    await vi.waitFor(async () => expect((await trials())[0]).toMatchObject({ status: "queued" }));
    await first.stop();

    await pool.query("UPDATE trials SET due_at=now()");
    const [bug] = CASE.bugs;
    const changed = { ...CASE, version: "changed", bugs: [{ ...bug!, id: "another" }] };
    const script = { review: () => [finding("New")], match: () => ["B1"] };
    const { models } = start({ script, cases: [changed] });
    await settled("done");
    expect(models.starts.map(({ model }) => model)).toEqual(["one", "one", "judge"]);
    expect(await findings()).toMatchObject([{ title: "New", bugs: ["another"] }]);
    // What the first review used still counts towards the limit.
    expect((await trials())[0]).toMatchObject({
      tested: { version: "changed", bugs: [{ id: "another" }] },
      input_tokens: 20,
      lost_tokens: 30,
    });
  });

  it("do not hold it against a model that its provider took too long", async () => {
    const { add, start, settled, trials } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    const silent = waiting();
    const loop = start({ model: silent.model, timeMs: 100 });
    await vi.waitFor(async () =>
      expect((await trials())[0]).toMatchObject({ status: "queued", reason: "provider" }),
    );
    await loop.stop();
    expect((await trials())[0]).toMatchObject({ attempts: 1, tested: null });
    await settled("queued");
  });

  it("count it against a model when it is too slow itself", async () => {
    const { add, start, settled, trials } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    // Each answer comes soon, but there is no end to them.
    const endless = new ScriptedModel(() =>
      Array<ScriptedTurn>(40).fill([{ tool: "read_file", input: { path: "src/pay.ts" } }]),
    );
    const slow: ExperimentsInput["model"] = (name) => {
      const inner = endless.languageModel(name) as Exclude<
        ReturnType<typeof endless.languageModel>,
        string
      >;
      return new Proxy(inner, {
        get: (target, key, receiver) =>
          key !== "doStream"
            ? (Reflect.get(target, key, receiver) as unknown)
            : async (options: unknown) => {
                await sleep(20);
                return (target.doStream as (given: unknown) => unknown).call(target, options);
              },
      });
    };
    start({ model: slow, timeMs: 300 });
    await settled("done");
    expect((await trials())[0]).toMatchObject({ reason: "time" });
  });

  it("keep what a judge was given when it comes to no result", async () => {
    const { add, start, settled, trials, findings } = await setup();
    await add([{ model: "silent", case: CASE.id }], { kind: "judges" });
    const silent = new ScriptedModel(() => Array<ScriptedTurn>(8).fill([{ text: "All good." }]));
    start({ model: (name) => silent.languageModel(name) });
    await settled("done");
    expect((await trials())[0]).toMatchObject({ reason: "invalid" });
    const kept = await findings();
    expect(kept).toHaveLength(CASE.labelled.length);
    expect(kept.every(({ known, verdict }) => known && verdict === null)).toBe(true);
  });

  it("tell the log what an unknown error was, but not its words", async () => {
    const { add, start, log, pool } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    await pool.query("ALTER TABLE trials ADD CHECK (review->>'overview' IS NULL)");
    start();
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith(
        "warn",
        expect.objectContaining({
          reason: "unknown",
          failure: null,
          error: "error",
          code: "23514",
          at: expect.arrayContaining([expect.stringContaining("store.ts")]) as string[],
        }),
        "A trial did not finish",
      ),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("violates");
  });

  it("say so when a case is gone, or a trial ended its process again and again", async () => {
    const { add, start, settled, trials, pool } = await setup();
    await add([
      { model: "one", case: "shop/removed" },
      { model: "one", case: CASE.id },
    ]);
    await pool.query("UPDATE trials SET attempts=4 WHERE position=1");
    start();
    await settled("failed", "failed");
    expect((await trials()).map(({ reason }) => reason)).toEqual(["no_case", "unknown"]);
  });
});

/** A model that answers once it is let to. */
function waiting(script: Script = {}) {
  let go = () => {};
  const until = new Promise<void>((resolve) => (go = resolve));
  const models = players(script);
  let asked = 0;
  return {
    go,
    asked: () => asked,
    model: ((name) => {
      const inner = models.languageModel(name) as Exclude<
        ReturnType<typeof models.languageModel>,
        string
      >;
      return new Proxy(inner, {
        get(target, key, receiver) {
          if (key !== "doStream") return Reflect.get(target, key, receiver) as unknown;
          return async (options: { abortSignal?: AbortSignal }) => {
            asked++;
            const { abortSignal } = options;
            await Promise.race([
              until,
              new Promise((_, reject) =>
                abortSignal?.addEventListener("abort", () => reject(new Error("aborted"))),
              ),
            ]);
            return (target.doStream as (given: object) => unknown).call(target, options);
          };
        },
      });
    }) as ExperimentsInput["model"],
  };
}

describe.skipIf(!hasTestDatabase)("the line of trials", () => {
  it("goes by the age of the experiment and the place in it", async () => {
    const { add, store } = await setup();
    await add([
      { model: "a", case: "1" },
      { model: "b", case: "1" },
    ]);
    await add([{ model: "c", case: "1" }], { kind: "judges" });
    const claimed: (TrialRun | null)[] = [];
    for (let count = 0; count < 4; count++) claimed.push(await store.claim());
    expect(claimed).toMatchObject([
      { model: "a", kind: "reviews", judge: "judge", attempts: 1, reviewed: null },
      { model: "b" },
      { model: "c", kind: "judges", judge: null },
      null,
    ]);
    expect(await store.open()).toBe(true);
  });

  it("takes up a trial whose process ended, and ignores what that process still says", async () => {
    const { add, store, pool, trials } = await setup();
    await add([{ model: "a", case: "1" }]);
    const first = (await store.claim())!;
    expect(await store.renew(first)).toBe(true);
    expect(await store.dueIn()).toBeNull();
    await pool.query("UPDATE trials SET lease_until=now()-interval '1 second'");
    const second = (await store.claim())!;
    expect(second).toMatchObject({ id: first.id, attempts: 2 });
    expect(await store.renew(first)).toBe(false);
    expect(await store.fail(first, "unknown")).toBe(false);
    expect((await trials())[0]).toMatchObject({ status: "running" });
    expect(await store.fail(second, "unknown")).toBe(true);
    expect(await store.open()).toBe(false);
  });

  it("starts nothing more once the tokens are used up, and ends what runs", async () => {
    const { add, start, settled, experiment } = await setup();
    await add(
      [1, 2, 3].map((repeat) => ({ model: "one", case: CASE.id, repeat })),
      { limit: 25 },
    );
    // Each of them takes 15.
    start({ atOnce: 1 });
    await settled("done", "done", "queued");
    expect(await experiment()).toMatchObject({ stopped_because: "tokens" });
    await sleep(60);
    await settled("done", "done", "queued");
  });

  it("is not stopped for its tokens when nothing is left to run", async () => {
    const { add, start, settled, experiment } = await setup();
    await add([{ model: "one", case: CASE.id }], { limit: 1 });
    start();
    await settled("done");
    expect(await experiment()).toMatchObject({ stopped_at: null });
  });

  it("puts back what runs when the process stops, without counting the try", async () => {
    const { add, start, trials } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    const slow = waiting();
    const loop = start({ model: slow.model });
    await vi.waitFor(() => expect(slow.asked()).toBe(1));
    await loop.stop();
    expect((await trials())[0]).toMatchObject({ status: "queued", attempts: 0, reason: null });
  });

  it("can be worked off by a process that ends with it", async () => {
    const { add, store, trials, log } = await setup();
    await add([
      { model: "one", case: CASE.id },
      { model: "one", case: CLEAN.id },
    ]);
    const models = players();
    const input: ExperimentsInput = {
      store,
      cases: [CASE, CLEAN],
      atOnce: 1,
      log,
      tickMs: 20,
      model: (name) => models.languageModel(name),
    };
    const never = new AbortController();
    await workOff(input, never.signal, 20);
    expect((await trials()).map(({ status }) => status)).toEqual(["done", "done"]);

    // Or when it is told to.
    await add([{ model: "one", case: CASE.id }]);
    const slow = waiting();
    const stop = new AbortController();
    const working = workOff({ ...input, model: slow.model }, stop.signal, 20);
    await vi.waitFor(() => expect(slow.asked()).toBe(1));
    stop.abort();
    await working;
    expect((await trials()).map(({ status }) => status).toSorted()).toEqual([
      "done",
      "done",
      "queued",
    ]);
  });

  it("knows which process says what it does", async () => {
    const { store, pool } = await setup();
    await store.tell({ model: "one", effort: "low", experiments: 0 });
    await store.tell({ model: "two", effort: "high", experiments: 3 });
    const { rows } = await pool.query("SELECT model,effort,experiments FROM settings");
    expect(rows).toEqual([{ model: "two", effort: "high", experiments: 3 }]);
  });
});

describe("findings to test a judge with", () => {
  it("come in groups as big as those of a review, in an order that says nothing", () => {
    const [bug] = CASE.labelled;
    const many = Array.from({ length: 23 }, (_, index) => ({ ...bug!, title: `Finding ${index}` }));
    const groups = knownFindings({ ...CASE, labelled: many });
    expect(groups.map(({ length }) => length)).toEqual([10, 10, 3]);
    const titles = groups.flat().map(({ title }) => title);
    expect(titles).not.toEqual(many.map(({ title }) => title));
    expect(titles.toSorted()).toEqual(many.map(({ title }) => title).toSorted());
    expect(groups[0]![0]).toMatchObject({ known: { bug: "zero-is-charged", because: null } });
  });
});
