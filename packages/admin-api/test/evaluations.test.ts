import { randomUUID } from "node:crypto";
import { hasTestDatabase } from "@af/db/testing";
import { reviewCases } from "@af/review-cases";
import { describe, expect, it, vi } from "vitest";
import type {
  AdminParts,
  EvaluationDetail,
  EvaluationList,
  EvaluationWorker,
  GradedFinding,
  Grading,
  Listed,
  Runner,
  Setup,
  Standing,
  TestCase,
  TestCaseDetail,
  TrialDetail,
} from "../src";
import { adminWith } from "../src/testing";
import {
  BIG,
  CLEAN,
  evaluationWith,
  FIRST,
  SECOND,
  settingsRow,
  SMALL,
  type TrialRow,
} from "./trials";

async function setup(parts: Partial<AdminParts> = {}, tables = true) {
  const { admin, pools } = await adminWith(tables ? ["reviews"] : [], {
    who: () => ({ id: "u1", name: "Ada" }),
    ...parts,
  });
  const pool = pools.reviews;
  return {
    admin,
    pool,
    ask: admin.ask,
    get: <T>(path: string) => admin.get<T>(path),
    list: () => admin.get<EvaluationList>("/evaluations"),
    detail: (id: string) => admin.get<EvaluationDetail>(`/evaluations/${id}`),
    runner: () => admin.get<Runner>("/evaluations/runner"),
    trials: async () =>
      (
        await pool.query<{
          model: string;
          effort: string | null;
          case_id: string;
          repeat: number;
          status: string;
          attempts: number;
        }>("SELECT * FROM trials ORDER BY position")
      ).rows,
  };
}

/** The process that runs evaluations on one machine. */
function worker(look: Partial<ReturnType<EvaluationWorker["look"]>> = {}) {
  const state = { running: false, atOnce: 4, said: null, ...look };
  return {
    look: () => state,
    prepare: vi.fn(async () => undefined),
    wake: vi.fn(() => void (state.running = true)),
    tell: vi.fn(async () => undefined),
  };
}

const NEW = {
  name: "Which one?",
  kind: "reviews",
  judge: "test:large",
  repeats: 2,
  tokenLimit: null,
  models: [
    { model: "test:small", effort: "low" },
    { model: "test:large", effort: "high" },
  ],
  cases: [FIRST.id, SECOND.id, CLEAN.id],
};

describe.skipIf(!hasTestDatabase)("who runs the trials", () => {
  it("is auto review, which says how many it runs", async () => {
    const { runner, pool } = await setup();
    expect(await runner()).toMatchObject({ state: "new", works: false, seenAt: null });
    await settingsRow(pool);
    expect(await runner()).toMatchObject({ state: "ready", works: true, atOnce: 2, said: [] });
    await pool.query("UPDATE settings SET seen_at=now()-interval '10 minutes'");
    expect(await runner()).toMatchObject({ state: "gone", works: true });
    await pool.query("UPDATE settings SET evaluations=0");
    expect(await runner()).toMatchObject({ state: "off", works: false, atOnce: 0 });
  });

  it("is a process on one machine, and the service with it if that runs some", async () => {
    const mine = worker();
    const { runner, pool } = await setup({ worker: mine });
    expect(await runner()).toMatchObject({ state: "ready", works: false, atOnce: 4 });
    mine.wake();
    expect(await runner()).toMatchObject({ state: "ready", works: true, atOnce: 4 });
    mine.look().running = false;
    await settingsRow(pool);
    expect(await runner()).toMatchObject({ state: "ready", works: true, atOnce: 6 });
    // It ends, and what it said of itself stays for a while.
    await pool.query("UPDATE settings SET evaluations=0");
    expect(await runner()).toMatchObject({ works: false });
  });

  it("is told with what went wrong", async () => {
    const { runner } = await setup({ worker: worker({ said: ["AF_X: Required"] }) });
    expect(await runner()).toMatchObject({ state: "broken", said: ["AF_X: Required"] });
  });

  it("cannot be told without the right to look", async () => {
    const { admin } = await setup();
    admin.database.pools.reviews.on(
      "connect",
      (client) => void client.query("SET ROLE pg_monitor"),
    );
    for (const path of ["/evaluations", "/evaluations/runner", "/evaluations/models"])
      expect([path, await admin.ask(path)]).toMatchObject([
        path,
        { status: 503, body: { area: "reviews", problem: "forbidden" } },
      ]);
  });
});

describe.skipIf(!hasTestDatabase)("a new evaluation", () => {
  it("has a trial for each model, case and time, in an order that shows something early", async () => {
    const { ask, pool, trials, list } = await setup();
    await settingsRow(pool);
    const { status, body } = await ask("/evaluations", NEW);
    expect([status, body]).toEqual([201, { id: expect.any(String) as string }]);
    const all = await trials();
    expect(all).toHaveLength(12);
    // Each model gets each case once before any gets one again, and all get a case in a row.
    expect(all.map(({ repeat }) => repeat)).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2]);
    expect(all.map(({ model }) => model)).toEqual(
      Array.from({ length: 12 }, (_, index) => (index % 2 ? "test:large" : "test:small")),
    );
    for (const start of [0, 6]) {
      const ids = all.slice(start, start + 6).map(({ case_id }) => case_id);
      expect([ids[0], ids[2], ids[4]]).toEqual([ids[1], ids[3], ids[5]]);
      expect(new Set(ids)).toEqual(new Set(NEW.cases));
    }
    expect(all[1]).toMatchObject({ effort: "high", status: "queued", attempts: 0 });
    expect(await list()).toMatchObject({
      total: 0,
      rows: [],
      active: [
        {
          name: "Which one?",
          judge: "test:large",
          startedBy: "Ada",
          state: "running",
          trials: { waiting: 12, running: 0, done: 0, failed: 0 },
          used: 0,
          lastAt: null,
          cases: 3,
          repeats: 2,
          tokenLimit: null,
          stopped: null,
          models: [{ model: "test:small", effort: "low", score: null }, { model: "test:large" }],
        },
      ],
    });
  });

  it("tries models as judges on findings whose grade is known, each one once", async () => {
    const { ask, pool, trials } = await setup();
    await settingsRow(pool);
    const judges = {
      ...NEW,
      kind: "judges",
      judge: null,
      repeats: 1,
      cases: [FIRST.id],
      models: [...NEW.models, { model: "test:small", effort: "high" }],
    };
    expect((await ask("/evaluations", judges)).status).toBe(201);
    expect(await trials()).toMatchObject([
      { model: "test:small", effort: null },
      { model: "test:large", effort: null },
    ]);
    const { rows } = await pool.query("SELECT kind,judge FROM evaluations");
    expect(rows).toEqual([{ kind: "judges", judge: null }]);
    // Nobody labelled findings for the changes that only differ in their size.
    expect(await ask("/evaluations", { ...judges, cases: [SMALL.id] })).toMatchObject({
      status: 409,
    });
  });

  it.each([
    [{ cases: ["shop/gone"] }, 409, /not there any more/],
    [{ models: [{ model: "test:other", effort: "low" }] }, 409, /test:other is not one/],
    [{ judge: "test:other" }, 409, /test:other is not one/],
    [{ judge: null }, 409, /Choose a model that grades/],
    [{ cases: [] }, 400, /cases/],
    [{ models: [] }, 400, /models/],
    [{ repeats: 6 }, 400, /repeats/],
    [{ tokenLimit: 0 }, 400, /tokenLimit/],
    [{ models: [{ model: "test:small", effort: "extreme" }] }, 400, /effort/],
  ])("is refused with %j", async (change, status, message) => {
    const { ask, pool, trials } = await setup();
    await settingsRow(pool);
    const answer = await ask("/evaluations", { ...NEW, ...change });
    expect(answer).toMatchObject({
      status,
      body: { message: expect.stringMatching(message) as string },
    });
    expect(await trials()).toEqual([]);
  });

  it("is refused where nobody would run it", async () => {
    const { ask, pool } = await setup();
    const off = {
      status: 409,
      body: { message: expect.stringContaining("AF_AUTO_REVIEW_EVALUATIONS") as string },
    };
    expect(await ask("/evaluations", NEW)).toMatchObject(off);
    await settingsRow(pool, 0);
    expect(await ask("/evaluations", NEW)).toMatchObject(off);
    // It will be back.
    await pool.query("UPDATE settings SET evaluations=1,seen_at=now()-interval '1 hour'");
    expect((await ask("/evaluations", NEW)).status).toBe(201);
  });

  it("starts the process of this machine, which first makes the tables", async () => {
    const mine = worker();
    const { ask, admin } = await setup({ worker: mine }, false);
    // Nothing is there, which is no mistake before the first one.
    expect(await admin.get("/evaluations")).toEqual({ active: [], total: 0, rows: [] });
    // The test makes no tables, so that there is nowhere to write to.
    expect((await ask("/evaluations", NEW)).status).toBe(503);
    expect(mine.prepare).toHaveBeenCalledOnce();
    expect(mine.wake).not.toHaveBeenCalled();
  });

  it("goes before what was left when this app was closed", async () => {
    const mine = worker();
    const { ask, pool, list, detail } = await setup({ worker: mine });
    const old = await evaluationWith(pool, [{ found: 1 }, { status: "queued" }]);
    const over = await evaluationWith(pool, [{ found: 1 }], { created: -70 });
    // Its process is gone, so it does not go on.
    expect(await detail(old.id)).toMatchObject({ state: "stopped", stopped: "closed" });
    expect((await ask("/evaluations", { ...NEW, repeats: 1 })).status).toBe(201);
    expect(mine.wake).toHaveBeenCalledOnce();
    expect(mine.prepare).not.toHaveBeenCalled();
    const { active, total, rows } = await list();
    expect(active.map(({ state, stopped }) => [state, stopped])).toEqual([["running", null]]);
    expect(total).toBe(2);
    expect(rows.map(({ state, stopped }) => [state, stopped])).toEqual([
      ["stopped", "closed"],
      ["finished", null],
    ]);
    // It can go on beside the new one.
    expect((await ask(`/evaluations/${old.id}/continue`, { tokenLimit: null })).status).toBe(200);
    expect(await detail(old.id)).toMatchObject({ state: "running", stopped: null });
    expect(await detail(over.id)).toMatchObject({ state: "finished", stopped: null });
  });
});

describe.skipIf(!hasTestDatabase)("an evaluation", () => {
  it("tells how each model did, with each of its trials", async () => {
    const { pool, detail } = await setup();
    await settingsRow(pool);
    const { id, trials } = await evaluationWith(
      pool,
      [
        { model: "small", found: 1, others: [{}, { verdict: "unclear" }] },
        { model: "large", found: 2, tokens: [3000, 0, 500] },
        { model: "small", test: CLEAN, others: [{ verdict: "real" }] },
        { model: "large", test: CLEAN, reason: "time" },
        { model: "small", test: SMALL, found: SMALL.bugs.length },
        { model: "large", test: SECOND, status: "failed", reason: "provider" },
        { model: "small", test: SECOND, status: "running" },
        // Its process went away.
        { model: "large", test: BIG, status: "running", lease: -1 },
      ],
      { token_limit: 90_000 },
    );
    const evaluation = await detail(id);
    expect(evaluation).toMatchObject({
      state: "running",
      trials: { waiting: 1, running: 1, done: 5, failed: 1 },
      tokenLimit: 90_000,
      judges: [],
      misjudged: [],
      // Four with 1,000 and 100, one with 3,000 and 500, and the judge of each.
      used: 4 * 1100 + 3500 + 5 * 55,
      judgeTokens: { input: 250, cached: 100, output: 25 },
      results: [
        { model: "large", bugs: { count: 2 }, unfinished: 1, clean: { of: 0 }, falseAlarms: 0 },
        {
          model: "small",
          bugs: { count: 1 },
          real: 1,
          unclear: 1,
          clean: { count: 1, of: 1 },
          falseAlarms: 0.5,
          sizes: [{ step: 0, reviews: 1 }],
        },
      ],
    });
    // Those that only differ in their size are last.
    expect(evaluation.cases.slice(-2)).toEqual([
      {
        id: SMALL.id,
        title: SMALL.request.title,
        bugs: SMALL.bugs.length,
        size: 0,
        lines: SMALL.lines.added + SMALL.lines.removed,
        changed: false,
        codebase: "Change size",
      },
      expect.objectContaining({ id: BIG.id, size: 1 }),
    ]);
    expect(evaluation.cells).toHaveLength(8);
    expect(evaluation.cells[0]).toEqual({
      id: trials[0],
      model: "small",
      effort: "low",
      caseId: FIRST.id,
      repeat: 1,
      status: "done",
      reason: null,
      planted: FIRST.bugs.length,
      found: 1,
      verdicts: { found: 1, real: 0, false: 1, unclear: 1 },
    });
    expect(evaluation.cells.slice(-1)).toMatchObject([{ status: "waiting", planted: 0 }]);
  });

  it("says when its cases or its reviewer are not the same all through", async () => {
    const { pool, detail } = await setup();
    const { id } = await evaluationWith(pool, [
      { found: 1 },
      { test: CLEAN, version: "older", reviewer_version: "r2" },
    ]);
    const { instructions, cases } = await detail(id);
    expect(instructions).toEqual({ reviewer: ["r1", "r2"], judge: ["j1"] });
    expect(cases.map(({ id, changed }) => [id, changed]).sort()).toEqual(
      [
        [FIRST.id, false],
        [CLEAN.id, true],
      ].sort(),
    );
  });

  it("with judges tells how far each can be trusted", async () => {
    const { pool, detail, list } = await setup();
    const bug = FIRST.bugs[0]!.id;
    const right = { known: { bug, because: null }, verdict: "found" as const, bugs: [bug] };
    const wrong = { known: { bug: null, because: "It is fine." }, verdict: "false" as const };
    const { id } = await evaluationWith(
      pool,
      [
        { model: "small", effort: null, others: [right, { ...wrong, verdict: "real" }] },
        { model: "large", effort: null, others: [right, wrong] },
        {
          model: "small",
          effort: null,
          test: SECOND,
          tokens: [500, 100, 50],
          others: [
            { ...right, verdict: "unclear", bugs: [], title: "Unsure" },
            // It says that it is right, though about another bug.
            { ...right, bugs: ["another"], title: "Mixed up" },
          ],
        },
      ],
      { kind: "judges", judge: null },
    );
    const evaluation = await detail(id);
    expect(evaluation).toMatchObject({
      results: [],
      judges: [
        { model: "large", done: 1, right: { count: 1, of: 1 }, wrong: { count: 1, of: 1 } },
        {
          model: "small",
          done: 2,
          right: { count: 1, of: 3 },
          wrong: { count: 0, of: 1 },
          unclear: 1,
          seconds: 40,
          tokens: { input: 1500, cached: 500, output: 150 },
        },
      ],
    });
    expect(evaluation.misjudged.map(({ title, verdict }) => [title, verdict]).sort()).toEqual([
      ["Mixed up", "found"],
      ["Something", "real"],
      ["Unsure", "unclear"],
    ]);
    expect((await list()).rows[0]!.models).toEqual([
      { model: "large", effort: null, score: 100, tied: false, handles: null },
      { model: "small", effort: null, score: 25, tied: false, handles: null },
    ]);
  });

  it("holds it against a judge when it comes to no result", async () => {
    const { pool, detail } = await setup();
    const known = { bug: FIRST.bugs[0]!.id, because: null };
    const graded = { known, verdict: "found" as const, bugs: [known.bug] };
    const { id } = await evaluationWith(
      pool,
      [
        { effort: null, others: [graded] },
        { effort: null, test: SECOND, reason: "steps", others: [{ known, verdict: null }] },
      ],
      { kind: "judges", judge: null },
    );
    const { judges, misjudged } = await detail(id);
    expect(judges).toMatchObject([{ done: 2, unfinished: 1, right: { count: 1, of: 2 } }]);
    // It said nothing of them that somebody could read.
    expect(misjudged).toEqual([]);
  });

  it("can be stopped, and goes on with what is left and what failed", async () => {
    const { pool, ask, detail, trials } = await setup();
    await settingsRow(pool);
    const { id } = await evaluationWith(pool, [
      { found: 1 },
      { status: "queued" },
      { status: "failed", reason: "judge" },
    ]);
    const stop = () => ask(`/evaluations/${id}/stop`, {});
    const goOn = (tokenLimit: number | null) => ask(`/evaluations/${id}/continue`, { tokenLimit });
    expect((await stop()).status).toBe(200);
    expect(await detail(id)).toMatchObject({ state: "stopped", stopped: "person" });
    expect(await goOn(1000)).toMatchObject({
      status: 409,
      body: { message: "It has used more tokens than that already." },
    });
    expect((await goOn(50_000)).status).toBe(200);
    expect(await detail(id)).toMatchObject({
      state: "running",
      stopped: null,
      tokenLimit: 50_000,
      trials: { waiting: 2, done: 1, failed: 0 },
    });
    expect((await trials()).map(({ attempts }) => attempts)).toEqual([1, 0, 0]);
    await pool.query("UPDATE trials SET status='done'");
    for (const answer of [await stop(), await goOn(null)]) expect(answer.status).toBe(409);
  });

  it("stands still where nothing runs evaluations any more, and cannot go on", async () => {
    const { pool, ask, detail } = await setup();
    await settingsRow(pool, 0);
    const { id } = await evaluationWith(pool, [{ found: 1 }, { status: "queued" }]);
    expect(await detail(id)).toMatchObject({ state: "stopped", stopped: "closed" });
    const { status, body } = await ask(`/evaluations/${id}/continue`, { tokenLimit: null });
    expect([status, body]).toMatchObject([
      409,
      { message: expect.stringContaining("EVALUATIONS") as string },
    ]);
    // It goes on by itself once somebody turns them on again.
    await pool.query("UPDATE settings SET evaluations=2");
    expect(await detail(id)).toMatchObject({ state: "running", stopped: null });
  });

  it("is still stopping while a trial of it runs", async () => {
    const { pool, ask, detail } = await setup();
    await settingsRow(pool);
    const { id } = await evaluationWith(pool, [{ status: "running" }, { status: "queued" }]);
    await ask(`/evaluations/${id}/stop`, {});
    expect(await detail(id)).toMatchObject({ state: "running", stopped: "person" });
  });

  it("can be deleted with all that came of it", async () => {
    const { pool, ask, list } = await setup();
    await settingsRow(pool);
    const { id } = await evaluationWith(pool, [{ found: 1 }]);
    const other = await evaluationWith(pool, [{ found: 1 }]);
    expect((await ask(`/evaluations/${id}/delete`, {})).status).toBe(200);
    expect((await list()).rows.map((row) => row.id)).toEqual([other.id]);
    const { rows } = await pool.query("SELECT count(*)::int AS left FROM trial_findings");
    expect(rows).toEqual([{ left: 1 }]);
    for (const path of ["", "/stop", "/continue", "/delete"])
      expect(
        (
          await ask(
            `/evaluations/${id}${path}`,
            path ? { ...(path === "/continue" && { tokenLimit: null }) } : undefined,
          )
        ).status,
      ).toBe(404);
  });

  it("is one of a list with pages, the newest first", async () => {
    const { pool, get } = await setup();
    for (let index = 0; index < 22; index++)
      await evaluationWith(pool, [], { name: `E${index}`, created: -index });
    const page = await get<EvaluationList>("/evaluations?skip=20");
    expect(page.total).toBe(22);
    expect(page.rows.map(({ name }) => name)).toEqual(["E20", "E21"]);
  });
});

describe.skipIf(!hasTestDatabase)("a trial", () => {
  const trialOf = async (parts: Partial<AdminParts> = {}) => {
    const test = await setup(parts);
    const { trials, findings } = await evaluationWith(test.pool, [
      { found: 1, others: [{ title: "Nonsense" }] },
      { status: "queued" },
    ]);
    return {
      ...test,
      findings,
      waiting: trials[1]!,
      trial: () => test.get<TrialDetail>(`/evaluations/trials/${trials[0]}`),
      rule: (body: object, finding = findings[1]!) =>
        test.ask(`/evaluations/findings/${finding}`, { bugs: [], because: "", ...body }),
    };
  };

  it("shows what was planted, what was found, and how it was graded", async () => {
    const { trial, get, waiting } = await trialOf();
    const [bug] = FIRST.bugs;
    expect(await trial()).toMatchObject({
      kind: "reviews",
      evaluationName: "Which one?",
      title: FIRST.request.title,
      changed: false,
      overview: "It adds something.",
      refuted: 1,
      read: ["a.ts"],
      attempts: 1,
      found: [bug!.id],
      judgeModel: "judge",
      tokens: { input: 1000 },
      planted: FIRST.bugs.map(({ id, problem, places }) => ({ id, problem, places })),
      findings: [
        { verdict: "found", bugs: [bug!.id], judged: { because: "The judge says so." } },
        { title: "Nonsense", verdict: "false", ruling: null, known: null },
      ],
    });
    expect(await get(`/evaluations/trials/${waiting}`)).toMatchObject({
      status: "waiting",
      findings: [],
      overview: null,
      read: [],
      omitted: [],
      planted: [{ id: bug!.id }, {}],
    });
  });

  it("counts as a person says, until they take it back", async () => {
    const { trial, rule, findings, detail } = await trialOf();
    const [, second] = FIRST.bugs;
    const before = await trial();
    const yes = await rule({ verdict: "found", bugs: [second!.id], because: " It is that one. " });
    expect(yes.status).toBe(200);
    const after = await trial();
    expect(after).toMatchObject({
      found: [FIRST.bugs[0]!.id, second!.id].sort(),
      verdicts: { found: 2, false: 0 },
      findings: [
        {},
        {
          verdict: "found",
          bugs: [second!.id],
          judged: { verdict: "false" },
          ruling: { by: "Ada", because: "It is that one.", at: expect.any(String) as string },
        },
      ],
    });
    expect((await detail(before.evaluation)).results).toMatchObject([
      { bugs: { count: 2 }, falseAlarms: 0 },
    ]);
    // The other way round: the judge took it for a bug.
    await rule({ verdict: "false" }, findings[0]);
    expect(await trial()).toMatchObject({ found: [second!.id], verdicts: { found: 1, false: 1 } });
    for (const finding of findings) await rule({ verdict: null }, finding);
    expect(await trial()).toEqual(before);
  });

  it("does not take every word for a grade", async () => {
    const { rule, pool } = await trialOf();
    expect(await rule({ verdict: "found" })).toMatchObject({ status: 409 });
    expect(await rule({ verdict: "found", bugs: ["no-such-bug"] })).toMatchObject({
      status: 409,
      body: { message: "This change has no such bug." },
    });
    expect((await rule({ verdict: "unclear" })).status).toBe(400);
    expect((await rule({ verdict: "real" }, randomUUID())).status).toBe(404);
    const { findings } = await evaluationWith(
      pool,
      [{ others: [{ known: { bug: null, because: "It is fine." } }] }],
      { kind: "judges", judge: null },
    );
    expect((await rule({ verdict: "real" }, findings[0])).status).toBe(409);
  });

  it("of a case that is not the same any more still says what was planted then", async () => {
    const { pool, get } = await setup();
    const { trials } = await evaluationWith(pool, [{ version: "older", found: 1 }]);
    const trial = await get<TrialDetail>(`/evaluations/trials/${trials[0]}`);
    expect(trial.changed).toBe(true);
    expect(trial.planted[0]).toMatchObject({ id: FIRST.bugs[0]!.id, problem: null, places: [] });
    await pool.query("UPDATE trials SET case_id='shop/gone'");
    expect(await get(`/evaluations/trials/${trials[0]}`)).toMatchObject({
      title: "shop/gone",
      changed: true,
      planted: [{}, {}],
    });
  });

  it("may be gone", async () => {
    const { ask } = await setup();
    expect((await ask(`/evaluations/trials/${randomUUID()}`)).status).toBe(404);
  });
});

describe.skipIf(!hasTestDatabase)("over all evaluations", () => {
  it("models are only ranked by what can be compared", async () => {
    const { pool, get } = await setup();
    await settingsRow(pool);
    const old = await evaluationWith(
      pool,
      [{ model: "large", found: 0, reviewer_version: "r0", finished: -500 }],
      { created: -600, name: "Before" },
    );
    await evaluationWith(pool, [{ model: "large", found: 0, finished: -400 }], {
      created: -450,
      judge: "another",
      name: "Another judge",
    });
    const last = await evaluationWith(pool, [
      { model: "small", found: 1 },
      { model: "large", found: 2 },
      { model: "large", found: 1, version: "older" },
      { model: "small", test: CLEAN, judge_version: null },
      { model: "small", test: SMALL, found: 3 },
      { model: "small", test: SECOND, judge_version: "j0", finished: -40 },
      { model: "small", test: SECOND, status: "failed", reason: "provider" },
    ]);
    const { results, past, ...standing } = await get<Standing>("/evaluations/models");
    expect(standing).toEqual({
      inUse: { model: "test:small", effort: "low" },
      judge: "judge",
      older: 4,
      cases: reviewCases().filter(({ size }) => size === null).length,
    });
    // The better one had only half of the cases, so it is not ahead of the other.
    expect(results).toMatchObject([
      { model: "small", reviews: 2, bugs: { count: 1 }, sizes: [{ step: 0 }], partly: false },
      { model: "large", reviews: 1, bugs: { count: 2 }, partly: true },
    ]);
    expect(past.map(({ name, model, judge }) => [name, model, judge])).toEqual([
      ["Before", "large", "judge"],
      ["Another judge", "large", "another"],
      ["Which one?", "small", "judge"],
      ["Which one?", "large", "judge"],
    ]);
    expect(past[0]).toMatchObject({ evaluation: old.id, score: { value: 0 }, cases: 1 });
    expect(past[3]).toMatchObject({ evaluation: last.id, cases: 1 });
  });

  it("a model is not ranked by what it did not finish alone", async () => {
    const { pool, get } = await setup();
    const unfinished: TrialRow = { test: SECOND, reason: "time", judge_version: null };
    // Its good review was graded before the judge was told something else.
    await evaluationWith(
      pool,
      [
        { model: "small", found: 2, finished: -500 },
        { model: "small", finished: -500, ...unfinished },
      ],
      { created: -600 },
    );
    await evaluationWith(pool, [
      { model: "large", found: 2, judge_version: "j2" },
      { model: "large", ...unfinished },
    ]);
    // Nothing of this one was graded, so no other grade is missing.
    await evaluationWith(pool, [{ model: "tiny", ...unfinished }]);
    const { results, older } = await get<Standing>("/evaluations/models");
    expect(older).toBe(2);
    expect(results.map(({ model, reviews, unfinished }) => [model, reviews, unfinished])).toEqual([
      ["large", 2, 1],
      ["tiny", 1, 1],
    ]);
  });

  it("a score tells what was different the last time", async () => {
    const { pool, get } = await setup();
    const both: TrialRow[] = [{}, { test: SECOND }];
    const later = (trials: TrialRow[], created: number, more: object = {}) =>
      evaluationWith(pool, trials, { created, name: String(created), ...more });
    await later(both, -90);
    // Some came to no result, and another model has nothing to do with it.
    await later([...both.map((row) => ({ ...row, judge_version: null })), { model: "large" }], -80);
    await later([{}], -70);
    await later([{ reviewer_version: "r2" }], -60);
    await later([{ reviewer_version: "r2" }], -50, { judge: "another" });
    await later([{ reviewer_version: "r2", judge_version: "j2" }], -40, { judge: "another" });
    await later([{ reviewer_version: "r2", judge_version: "j2", version: "older" }], -30);
    const { past } = await get<Standing>("/evaluations/models");
    expect(past.map(({ name, model, differs }) => [name, model, differs])).toEqual([
      ["-90", "small", []],
      ["-80", "small", []],
      ["-80", "large", []],
      ["-70", "small", ["cases"]],
      ["-60", "small", ["reviewer"]],
      ["-50", "small", ["judge"]],
      ["-40", "small", ["judge"]],
      ["-30", "small", ["cases", "judge"]],
    ]);
  });

  it("there may be nothing to rank yet", async () => {
    const { get } = await setup({}, false);
    expect(await get<Standing>("/evaluations/models")).toMatchObject({
      inUse: null,
      judge: null,
      results: [],
      past: [],
      older: 0,
    });
    expect(await get<Grading>("/evaluations/grading")).toMatchObject({ judges: [], open: 0 });
    expect(await get("/evaluations/findings")).toEqual({ total: 0, rows: [] });
    expect((await get<TestCase[]>("/evaluations/cases"))[0]).toMatchObject({ reviews: 0 });
  });

  it("test cases tell which bugs nobody finds", async () => {
    const { pool, get } = await setup();
    await evaluationWith(pool, [
      { model: "small", found: 1, others: [{}, { verdict: "real", title: "Another one" }] },
      { model: "large", found: 1 },
      { model: "large", found: 2, version: "older" },
    ]);
    const cases = await get<TestCase[]>("/evaluations/cases");
    expect(cases.map(({ id }) => id)).toEqual(reviewCases().map(({ id }) => id));
    const found = cases.find(({ id }) => id === FIRST.id)!;
    expect(found).toMatchObject({
      title: FIRST.request.title,
      codebase: { id: FIRST.codebase.id },
      reviews: 2,
      falseAlarms: 1,
      size: null,
      files: FIRST.changes.length,
      bugs: [{ found: { count: 2, of: 2 } }, { found: { count: 0, of: 2 } }],
    });
    const detail = await get<TestCaseDetail>(
      `/evaluations/case?id=${encodeURIComponent(FIRST.id)}`,
    );
    expect(detail).toMatchObject({
      request: { title: FIRST.request.title },
      planted: [{ id: FIRST.bugs[0]!.id }, {}],
      models: [
        { model: "small", reviews: 1, found: [{ count: 1 }, { count: 0 }], falseAlarms: 1 },
        { model: "large", reviews: 1, falseAlarms: 0 },
      ],
      others: [{ title: "Another one", verdict: "real" }, { verdict: "false" }],
    });
    expect(detail.changed.map(({ path }) => path).sort()).toEqual(
      FIRST.changes.map(({ newPath }) => newPath).sort(),
    );
    expect(detail.changed[0]!.lines!.length).toBeGreaterThan(0);
    // Of all files together, as many as the change as a whole.
    expect({
      added: detail.changed.reduce((all, { added }) => all + added, 0),
      removed: detail.changed.reduce((all, { removed }) => all + removed, 0),
    }).toEqual(FIRST.lines);
  });

  it("leaves out the text that only makes a change bigger", async () => {
    const { get, ask } = await setup();
    const { changed } = await get<TestCaseDetail>(
      `/evaluations/case?id=${encodeURIComponent(BIG.id)}`,
    );
    const service = BIG.bugs[0]!.places[0]!.path.split("/").slice(0, 2).join("/");
    for (const { path, lines, added } of changed) {
      expect([path, lines !== null]).toEqual([path, path.startsWith(service + "/")]);
      expect(added).toBeGreaterThan(0);
    }
    expect((await ask("/evaluations/case?id=shop/none")).status).toBe(404);
  });

  it("grades wait for a person where the judge was not sure", async () => {
    const { pool, get } = await setup();
    const known = { bug: null, because: "It is fine." };
    await evaluationWith(
      pool,
      [
        { others: [{ known }], version: "older" },
        { others: [{ known }, { known, verdict: "real" }] },
        { others: [{ known }], judge_version: "j0", finished: -90 },
      ],
      { kind: "judges", judge: null, created: -100 },
    );
    const bug = FIRST.bugs[0]!.id;
    await evaluationWith(
      pool,
      [
        {
          found: 1,
          others: [
            { verdict: "real", title: "Real" },
            { verdict: "unclear", title: "Unclear" },
            { verdict: "unclear", ruling: "false", title: "Overruled" },
            { verdict: "real", ruling: "real", title: "Agreed" },
            { verdict: "found", bugs: [bug], ruling: "found", ruled_bugs: ["other"] },
          ],
        },
      ],
      { judge: "newest" },
    );
    const labelled = reviewCases().flatMap((test) => (test.size === null ? test.labelled : []));
    expect(await get<Grading>("/evaluations/grading")).toMatchObject({
      // Nobody can agree with a judge that was not sure.
      inUse: "newest",
      open: 2,
      people: { count: 1, of: 2 },
      labelled: { count: labelled.filter(({ bug }) => bug).length, of: labelled.length },
      // Not with what the judge was told before, nor with what the case was before.
      judges: [{ model: "small", done: 1, wrong: { count: 1, of: 2 } }],
    });
    const open = await get<Listed<GradedFinding>>("/evaluations/findings");
    expect(open.rows.map(({ title }) => title)).toEqual(["Unclear", "Real"]);
    const ruled = await get<Listed<GradedFinding>>("/evaluations/findings?filter=ruled");
    expect(ruled.total).toBe(3);
    expect(ruled.rows.map(({ ruling, verdict }) => [ruling, verdict])).toContainEqual([
      "false",
      "unclear",
    ]);
  });

  it("a form knows what can be chosen, and what it took before", async () => {
    const { pool, get } = await setup({
      models: () => ({ available: ["test:tiny", "test:small"], author: "test:large" }),
    });
    const empty = await get<Setup>("/evaluations/setup");
    expect(empty).toMatchObject({
      models: ["test:tiny", "test:small", "test:large"],
      judge: "test:large",
      inUse: null,
      efforts: ["low", "medium", "high"],
      usual: [],
    });
    expect(empty.cases).toHaveLength(reviewCases().length);
    expect(empty.cases.find(({ id }) => id === FIRST.id)).toMatchObject({
      title: FIRST.request.title,
      bugs: FIRST.bugs.length,
      labelled: FIRST.labelled.length,
    });
    await pool.query("INSERT INTO settings VALUES(true,'test:used','high',1,now())");
    await evaluationWith(pool, [{}, { tokens: [2000, 0, 300], seconds: 40 }], {
      judge: "test:tiny",
    });
    expect(await get<Setup>("/evaluations/setup")).toMatchObject({
      models: ["test:tiny", "test:small", "test:used", "test:large"],
      judge: "test:tiny",
      inUse: { model: "test:used", effort: "high" },
      usual: [{ model: "small", effort: "low", caseId: FIRST.id, tokens: 1755, seconds: 30 }],
    });
  });
});
