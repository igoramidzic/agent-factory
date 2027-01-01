import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { workOff, type LanguageModel } from "@af/core";
import { ScriptedModel, type ScriptedTurn } from "@af/core/testing";
import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase, hasTestDatabase } from "@af/db/testing";
import { createModelRegistry } from "@af/models";
import { recordTraces } from "@af/tracing/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { migrations } from "../src/database";
import { knownFindings, startEvaluations, type EvaluationsInput } from "../src/evaluations/run";
import { JUDGE } from "../src/evaluations/judge";
import { TrialStore, type TrialRun } from "../src/evaluations/store";
import { REVIEWER } from "../src/reviewer";
import { reviewDatabase } from "./database";
import { CASE, CLEAN, finding, players, type Script } from "./shop";

type Trial = { model: string; case: string; status?: string; repeat?: number; effort?: string };
interface Evaluation {
  kind?: "reviews" | "judges";
  judge?: string | null;
  limit?: number;
}

async function setup() {
  const { pool } = await reviewDatabase();
  const store = new TrialStore(pool);
  /** As the admin app adds one. */
  const add = async (
    trials: Trial[],
    { kind = "reviews", judge = "judge", limit }: Evaluation = {},
  ) => {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO evaluations(name,kind,model,effort,judge,token_limit)
       VALUES('E',$1,$2,$3,$4,$5) RETURNING id`,
      [
        kind,
        trials[0]?.model ?? "one",
        trials[0]?.effort ?? null,
        kind === "judges" ? null : judge,
        limit ?? null,
      ],
    );
    const { id } = rows[0]!;
    for (const [position, trial] of trials.entries())
      await pool.query(
        `INSERT INTO trials(evaluation_id,position,model,effort,case_id,repeat)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [id, position, trial.model, trial.effort ?? null, trial.case, trial.repeat ?? 1],
      );
    return id;
  };
  const trials = async () =>
    (
      await pool.query<Record<string, unknown> & { status: string; reason: string | null }>(
        "SELECT * FROM trials ORDER BY evaluation_id,position",
      )
    ).rows;
  const findings = async () =>
    (await pool.query<Record<string, unknown>>("SELECT * FROM trial_findings ORDER BY position"))
      .rows;
  const evaluation = async () =>
    (
      await pool.query<{ stopped_because: string | null; stopped_at: Date | null }>(
        "SELECT * FROM evaluations",
      )
    ).rows[0]!;
  const log = vi.fn();
  const start = (options: Partial<EvaluationsInput> & { script?: Script } = {}) => {
    const { script, ...rest } = options;
    const models = players(script);
    const loop = startEvaluations({
      store,
      cases: [CASE, CLEAN],
      atOnce: 2,
      log,
      tickMs: 20,
      model: (name) => models.languageModel(name),
      ...rest,
    });
    onTestFinished(() => loop.stop());
    return { ...loop, models };
  };
  const settled = (...statuses: string[]) =>
    vi.waitFor(async () => expect((await trials()).map(({ status }) => status)).toEqual(statuses), {
      timeout: 5000,
    });
  return { pool, store, add, trials, findings, evaluation, start, settled, log };
}

/** A provider that answers each request like this. */
const provider = (status: number, message: string) =>
  createModelRegistry(
    { AF_MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test", GOOGLE_VERTEX_LOCATION: "x" },
    {
      fetch: async () =>
        Response.json(
          { type: "error", error: { type: "error", message } },
          { status, headers: { "retry-after-ms": "1" } },
        ),
    },
  ).languageModel("anthropic:claude");

/** A model that talks and never hands in a result. */
function withoutResult(): EvaluationsInput["model"] {
  const talking = new ScriptedModel(() => Array<ScriptedTurn>(8).fill([{ text: "All good." }]));
  return (name) => talking.languageModel(name);
}

/** The same models, each of whose answers has to wait for something first. */
const delayed =
  (
    models: Pick<ScriptedModel, "languageModel">,
    wait: (signal?: AbortSignal) => Promise<unknown>,
  ) =>
  (name: string) => {
    const inner = models.languageModel(name) as Exclude<LanguageModel, string>;
    return new Proxy(inner, {
      get: (target, key, receiver) =>
        key !== "doStream"
          ? (Reflect.get(target, key, receiver) as unknown)
          : async (options: { abortSignal?: AbortSignal }) => {
              await wait(options.abortSignal);
              return (target.doStream as (given: object) => unknown).call(target, options);
            },
    });
  };

/** Models that never answer, until they are stopped. */
function unanswered() {
  const wait = vi.fn(
    (signal?: AbortSignal) =>
      new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
  );
  return { wait, model: delayed(players(), wait) };
}

/** What goes to Braintrust during a test. */
async function recorded(everything?: boolean) {
  const traces = await recordTraces("auto-review", everything);
  onTestFinished(() => traces.close());
  return traces;
}

describe.skipIf(!hasTestDatabase)("evaluations", () => {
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
    start({ model: withoutResult() });
    await settled("done");
    const [trial] = await trials();
    expect(trial).toMatchObject({ reason: "invalid", tested: { version: CASE.version } });
    expect(trial!.input_tokens).toBeGreaterThan(0);
    expect(trial!.reviewer_version).toMatch(/^[0-9a-f]{12}$/);
  });

  it("wait when the account may not go on, and lose nothing", async () => {
    const { add, start, settled, trials, evaluation, log, pool } = await setup();
    await add([
      { model: "one", case: CASE.id },
      { model: "one", case: CLEAN.id },
    ]);
    const said = "You have reached your specified API usage limits. Account 12345.";
    const limited = start({ model: () => provider(400, said) });
    await vi.waitFor(async () =>
      expect(await evaluation()).toMatchObject({ stopped_because: "limit" }),
    );
    await limited.stop();
    for (const trial of await trials())
      expect(trial).toMatchObject({ status: "queued", attempts: 0, claim: null });
    expect((await trials())[0]!.reason).toBe("provider");
    // A provider's own words can hold parts of the request.
    expect(JSON.stringify(log.mock.calls)).not.toContain("12345");

    await pool.query("UPDATE evaluations SET stopped_at=NULL,stopped_because=NULL");
    start();
    await settled("done", "done");
  });

  it("tell a key that is refused and a model that is not there from a bad review", async () => {
    const { add, start, settled, trials, evaluation, pool } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    const refused = start({ model: () => provider(401, "invalid x-api-key") });
    await vi.waitFor(async () =>
      expect(await evaluation()).toMatchObject({ stopped_because: "key" }),
    );
    await refused.stop();
    await pool.query("UPDATE evaluations SET stopped_at=NULL,stopped_because=NULL");
    const unknown = start({ model: () => provider(404, "model: nope") });
    await settled("failed");
    await unknown.stop();
    expect((await trials())[0]).toMatchObject({ reason: "unknown_model", attempts: 1 });
    expect((await evaluation()).stopped_at).toBeNull();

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

  it("are experiments in Braintrust, one for each contender", async () => {
    const traces = await recorded(true);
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
    const silent = withoutResult();
    start({ model: (name) => (name === "silent" ? silent(name) : playing.languageModel(name)) });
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
    const traces = await recorded();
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
    const traces = await recorded();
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

  it("run fewer at once while a provider is busy, and more again once it is not", async () => {
    const { add, trials, pool, log, start, settled } = await setup();
    await add(Array.from({ length: 8 }, (_, repeat) => ({ model: "one", case: CLEAN.id, repeat })));
    let busy = true;
    // All of them are under way before the provider turns the first one away.
    let asked = 0;
    let running = 0;
    let most = 0;
    const models = players();
    const calm = delayed(models, async () => {
      most = Math.max(most, ++running);
      await sleep(30);
      running--;
    });
    const turnedAway = { languageModel: () => provider(429, "Too many requests") };
    const refused = delayed(turnedAway, async () => {
      asked++;
      await vi.waitFor(() => expect(asked).toBeGreaterThanOrEqual(8), { timeout: 4000 });
    });
    start({ atOnce: 8, model: (name) => (busy ? refused(name) : calm(name)) });
    await vi.waitFor(
      async () => {
        const waiting = (await trials()).filter(({ reason }) => reason === "provider");
        expect(waiting).toHaveLength(8);
      },
      { timeout: 5000 },
    );
    // They ran together, so they count as one sign, and as no try of theirs.
    for (const trial of await trials()) {
      expect(trial).toMatchObject({ status: "queued", attempts: 0 });
      expect((trial.due_at as Date).getTime() - Date.now()).toBeGreaterThan(30_000);
    }
    const said = log.mock.calls.filter(([, , message]) => /busy/.test(message as string));
    expect(said.map(([, { atOnce }]) => atOnce as number)).toEqual(Array(8).fill(4));
    busy = false;
    await pool.query("UPDATE trials SET due_at=now()");
    await settled(...Array<string>(8).fill("done"));
    expect(most).toBe(4);
  });

  it("give up on a provider that is busy even with one at a time", async () => {
    const { add, start, settled, trials, pool } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    start({ atOnce: 1, model: () => provider(429, "Too many requests") });
    for (const attempts of [1, 2, 3]) {
      await vi.waitFor(async () =>
        expect((await trials())[0]).toMatchObject({ status: "queued", attempts }),
      );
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
    // It waits before it has begun, too.
    await vi.waitFor(async () =>
      expect((await trials())[0]).toMatchObject({ status: "queued", attempts: 1 }),
    );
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
    const silent = unanswered();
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
    const slow = delayed(endless, () => sleep(20));
    start({ model: slow, timeMs: 300 });
    await settled("done");
    expect((await trials())[0]).toMatchObject({ reason: "time" });
  });

  it("keep what a judge was given when it comes to no result", async () => {
    const { add, start, settled, trials, findings } = await setup();
    await add([{ model: "silent", case: CASE.id }], { kind: "judges" });
    start({ model: withoutResult() });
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

describe.skipIf(!hasTestDatabase)("the line of trials", () => {
  it("goes by the age of the evaluation and the place in it", async () => {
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

  it("runs fewer at once of those that need a scarce model, and others beside them", async () => {
    const { add, start, trials } = await setup();
    await add([
      { model: "scarce:a", case: CASE.id, repeat: 1 },
      { model: "scarce:a", case: CASE.id, repeat: 2 },
      { model: "b", case: CASE.id },
    ]);
    // A judge counts, too.
    await add([{ model: "c", case: CASE.id }], { judge: "scarce:judge" });
    const statuses = async () =>
      (await trials()).map(({ model, status }) => `${String(model)} ${status}`).sort();
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const { models } = start({
      atOnce: 10,
      scarce: { prefix: "scarce:", atOnce: 1 },
      model: (name) =>
        delayed(models, () => (name === "scarce:a" ? released : Promise.resolve()))(name),
    });
    const waiting = ["b done", "c queued", "scarce:a queued", "scarce:a running"];
    await expect.poll(statuses).toEqual(waiting);
    // There was room for the others all this time.
    await sleep(100);
    expect(await statuses()).toEqual(waiting);
    release();
    await expect
      .poll(statuses, { timeout: 5000 })
      .toEqual(["b done", "c done", "scarce:a done", "scarce:a done"]);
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
    const { add, start, settled, evaluation, store } = await setup();
    await add(
      [1, 2, 3].map((repeat) => ({ model: "one", case: CASE.id, repeat })),
      { limit: 25 },
    );
    // Each of them takes 15.
    start({ atOnce: 1 });
    await settled("done", "done", "queued");
    expect(await evaluation()).toMatchObject({ stopped_because: "tokens" });
    expect(await store.claim()).toBeNull();
  });

  it("is not stopped for its tokens when nothing is left to run", async () => {
    const { add, start, settled, evaluation } = await setup();
    await add([{ model: "one", case: CASE.id }], { limit: 1 });
    start();
    await settled("done");
    expect(await evaluation()).toMatchObject({ stopped_at: null });
  });

  it("puts back what runs when the process stops, without counting the try", async () => {
    const { add, start, trials } = await setup();
    await add([{ model: "one", case: CASE.id }]);
    const slow = unanswered();
    const loop = start({ model: slow.model });
    await vi.waitFor(() => expect(slow.wait).toHaveBeenCalledOnce());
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
    const input: EvaluationsInput = {
      store,
      cases: [CASE, CLEAN],
      atOnce: 1,
      log,
      tickMs: 20,
      model: (name) => models.languageModel(name),
    };
    const open = () => store.open();
    const never = new AbortController();
    await workOff(startEvaluations(input), { open, stopped: never.signal, everyMs: 20 });
    expect((await trials()).map(({ status }) => status)).toEqual(["done", "done"]);

    // Or when it is told to.
    await add([{ model: "one", case: CASE.id }]);
    const slow = unanswered();
    const stop = new AbortController();
    const working = workOff(startEvaluations({ ...input, model: slow.model }), {
      open,
      stopped: stop.signal,
      everyMs: 20,
    });
    await vi.waitFor(() => expect(slow.wait).toHaveBeenCalledOnce());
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
    await store.tell({ model: "one", effort: "low", evaluations: 0 });
    await store.tell({ model: "two", effort: "high", evaluations: 3 });
    const { rows } = await pool.query(
      `SELECT model,effort,evaluations,reviewer_version,judge_version FROM settings`,
    );
    expect(rows).toEqual([
      {
        model: "two",
        effort: "high",
        evaluations: 3,
        reviewer_version: REVIEWER.version,
        judge_version: JUDGE.version,
      },
    ]);
    // The text stays, for whoever wants to know later what a version was.
    const told = await pool.query("SELECT version,kind,parts FROM instructions ORDER BY kind DESC");
    expect(told.rows).toEqual([
      { ...REVIEWER, kind: "reviewer" },
      { ...JUDGE, kind: "judge" },
    ]);
  });
});

/** The tables as they were before one of the migrations. */
async function databaseBefore(migration: string) {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const pool = createPool(databaseUrl, { schema: "auto_review" });
  const before = await mkdtemp(join(tmpdir(), "af-migrations-"));
  onTestFinished(async () => {
    await pool.end();
    await Promise.all([drop(), rm(before, { recursive: true })]);
  });
  for (const file of (await readdir(migrations)).filter((name) => name < migration))
    await copyFile(join(migrations, file), join(before, file));
  await migrate(pool, before);
  return pool;
}

describe.skipIf(!hasTestDatabase)("evaluations from when they were called experiments", () => {
  it("keep their name, their trials and what these found", async () => {
    const pool = await databaseBefore("0008");
    await pool.query("INSERT INTO settings(model,effort,experiments) VALUES('one','low',2)");
    await pool.query(
      `WITH e AS (INSERT INTO experiments(name,kind,judge) VALUES('Which one?','reviews','judge')
         RETURNING id),
       t AS (INSERT INTO trials(experiment_id,position,model,case_id,repeat,status)
         SELECT id,0,'one','shop/a',1,'done' FROM e RETURNING id)
       INSERT INTO trial_findings(trial_id,position,title,problem,path,line)
         SELECT id,0,'Zero is charged','It is.','a.ts',1 FROM t`,
    );
    expect(await migrate(pool, migrations)).toContain("0008_evaluations");
    const { rows } = await pool.query(
      `SELECT e.name,t.model,f.title,s.evaluations FROM evaluations e
       JOIN trials t ON t.evaluation_id=e.id JOIN trial_findings f ON f.trial_id=t.id, settings s`,
    );
    expect(rows).toEqual([
      { name: "Which one?", model: "one", title: "Zero is charged", evaluations: 2 },
    ]);
  });
});

describe.skipIf(!hasTestDatabase)("evaluations from when they had several models", () => {
  it("become one for each model, with all that came of it", async () => {
    const pool = await databaseBefore("0010");
    await pool.query(
      `WITH e AS (INSERT INTO evaluations(name,kind,judge,started_by,token_limit,stopped_at,
           stopped_because) VALUES('Which one?','reviews','judge','Ada',900,now(),'person')
         RETURNING id),
       t AS (INSERT INTO trials(evaluation_id,position,model,effort,case_id,repeat,status)
         SELECT id,n,(ARRAY['one','one','two'])[n%3+1],(ARRAY['low','high',NULL])[n%3+1],
           'shop/a',n/3+1,'done' FROM e,generate_series(0,5) AS n RETURNING id,position)
       INSERT INTO trial_findings(trial_id,position,title,problem,path,line)
         SELECT id,0,'F'||position,'It is.','a.ts',1 FROM t`,
    );
    await pool.query(
      `WITH e AS (INSERT INTO evaluations(name,kind,token_limit) VALUES('Alone','judges',900)
         RETURNING id)
       INSERT INTO trials(evaluation_id,position,model,case_id,repeat) SELECT id,0,'one','shop/a',1
         FROM e`,
    );
    await pool.query("INSERT INTO evaluations(name,kind) VALUES('Empty','judges')");
    const { rows: before } = await pool.query("SELECT id FROM evaluations WHERE name='Which one?'");
    expect(await migrate(pool, migrations)).toContain("0010_one_model");
    const { rows } = await pool.query<{ id: string }>(
      `SELECT e.id,e.name,e.kind,e.model,e.effort,e.judge,e.started_by,e.token_limit::int AS limit,
         e.stopped_because,min(e.created_at)=max(o.created_at) AS "sameDay",
         (SELECT array_agg(f.title ORDER BY t.position) FROM trials t
           JOIN trial_findings f ON f.trial_id=t.id
           WHERE t.evaluation_id=e.id AND t.model=e.model
             AND t.effort IS NOT DISTINCT FROM e.effort) AS found
       FROM evaluations e JOIN evaluations o ON o.name=e.name GROUP BY e.id
       ORDER BY e.name,e.model,e.effort DESC`,
    );
    const shared = {
      name: "Which one?",
      kind: "reviews",
      judge: "judge",
      started_by: "Ada",
      // Together they may still use as much.
      limit: 300,
      stopped_because: "person",
      sameDay: true,
    };
    expect(rows).toMatchObject([
      { name: "Alone", model: "one", effort: null, limit: 900 },
      { ...shared, model: "one", effort: "low", found: ["F0", "F3"] },
      { ...shared, model: "one", effort: "high", found: ["F1", "F4"] },
      { ...shared, model: "two", effort: null, found: ["F2", "F5"] },
    ]);
    // Links to it still lead somewhere.
    expect(rows[1]!.id).toBe((before as { id: string }[])[0]!.id);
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
