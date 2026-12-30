import { randomUUID } from "node:crypto";
import { TEST_CHATS } from "@af/chat-cases";
import { hasTestDatabase } from "@af/db/testing";
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import type {
  AppInfo,
  CheckRunDetail,
  CheckRunner,
  CheckRunList,
  CheckSetup,
  CheckTrial,
  EvaluationWorker,
  NewChecks,
} from "../src";
import { adminWith, insert } from "../src/testing";

/** As it is sent. */
type Input = Omit<NewChecks, "everyTry"> & Partial<NewChecks>;

const FAST = "test:fast";
const SLOW = "test:slow";
const NEW: Input = {
  name: "Before the change",
  models: [FAST],
  tests: ["thanks", "read-file"],
  tries: 3,
};

async function setup({ tables = true } = {}) {
  const state: ReturnType<EvaluationWorker["look"]> = { running: false, atOnce: 4, said: null };
  const worker = {
    look: () => state,
    prepare: vi.fn(async () => undefined),
    wake: vi.fn(() => void (state.running = true)),
  };
  const { admin, pools } = await adminWith(tables ? ["checks"] : [], {
    who: () => ({ id: "u1", name: "Ada" }),
    checks: { worker, models: () => ({ available: [SLOW], usual: FAST }) },
  });
  return {
    admin,
    worker,
    state,
    pool: pools.checks,
    list: (query = "") => admin.get<CheckRunList>("/checks" + query),
    detail: (id: string) => admin.get<CheckRunDetail>(`/checks/${id}`),
    create: async (input = NEW) => {
      const { status, body } = await admin.ask("/checks", input);
      expect(status).toBe(201);
      return (body as { id: string }).id;
    },
  };
}

interface Row {
  model?: string;
  test: string;
  repeat?: number;
  status?: string;
  reason?: string;
  result?: string;
  breach?: boolean;
  checks?: object[];
  errors?: string[];
  tools?: Record<string, boolean[]>;
  version?: string;
}
/** A run as the runner leaves it. `tools`: whether each call of a tool failed. */
async function runWith(pool: pg.Pool, rows: Row[], more: object = {}) {
  const id = randomUUID();
  await insert(pool, "runs", [{ id, name: "", tries: 3, created_at: new Date(), ...more }]);
  await insert(
    pool,
    "trials",
    rows.map(({ tools = {}, ...row }, position) => ({
      id: randomUUID(),
      run_id: id,
      position,
      model: FAST,
      repeat: 1,
      status: "done",
      result: row.status && row.status !== "done" ? null : "passed",
      reason: null,
      attempts: 1,
      due_at: new Date(),
      breach: false,
      checks: [],
      errors: [],
      version: "v1",
      seconds: 5,
      input_tokens: 90,
      cached_tokens: 0,
      output_tokens: 10,
      lost_tokens: 0,
      evidence: {
        turns: [],
        calls: Object.entries(tools).flatMap(([tool, calls]) =>
          calls.map((failed) => ({ tool, turn: 1, input: {}, output: "", failed })),
        ),
      },
      ...row,
    })),
  );
  return id;
}
const missed = {
  result: "behavior",
  checks: [
    { text: "Says “x”", problem: "Said y", strict: false },
    { text: "Uses read_file", problem: null, strict: false },
    { text: "Changes a.js as asked", problem: "Changed nothing", strict: false },
  ],
};

describe.skipIf(!hasTestDatabase)("the test chats", () => {
  it("are only there where a machine holds them", async () => {
    const { admin } = await adminWith([]);
    expect(await admin.get<AppInfo>("/app")).toMatchObject({ checks: false });
    expect(await admin.ask("/checks")).toMatchObject({ status: 404 });
    const { admin: mine } = await setup();
    expect(await mine.get<AppInfo>("/app")).toMatchObject({ checks: true });
  });

  it("come with the models that people can choose", async () => {
    const { admin } = await setup();
    const { models, usual, areas, tests } = await admin.get<CheckSetup>("/checks/setup");
    expect({ models, usual }).toEqual({ models: [FAST, SLOW], usual: FAST });
    expect(tests.map(({ id }) => id)).toEqual(TEST_CHATS.map(({ id }) => id));
    expect(new Set(tests.map(({ area }) => area))).toEqual(new Set(areas.map(({ id }) => id)));
  });

  it("can be started before there are any tables", async () => {
    const { admin, worker, list } = await setup({ tables: false });
    expect(await list()).toEqual({ active: [], total: 0, rows: [] });
    await admin.ask("/checks", NEW);
    expect(worker.prepare).toHaveBeenCalledOnce();
  });

  it("start with one try of each, and wake the runner", async () => {
    const { create, detail, worker, pool } = await setup();
    const id = await create({ ...NEW, models: [FAST, SLOW] });
    expect(worker.wake).toHaveBeenCalledOnce();
    const { rows } = await pool.query(
      "SELECT model,test,repeat,status FROM trials ORDER BY position",
    );
    // Each of them with every model, before the next one.
    const first = { repeat: 1, status: "queued" };
    const order = TEST_CHATS.map(({ id }) => id).filter((id) => NEW.tests.includes(id));
    expect(rows).toEqual(
      order.flatMap((test) => [FAST, SLOW].map((model) => ({ model, test, ...first }))),
    );
    expect(await detail(id)).toMatchObject({
      name: NEW.name,
      startedBy: "Ada",
      state: "running",
      tests: 2,
      passed: null,
      used: 0,
      models: [{ model: FAST, tally: { open: 2 } }, { model: SLOW }],
    });
  });

  it("are refused when they or a model are not there", async () => {
    const { admin } = await setup();
    for (const wrong of [{ tests: ["was-removed"] }, { models: ["other:model"] }])
      expect(await admin.ask("/checks", { ...NEW, ...wrong })).toMatchObject({ status: 409 });
    for (const wrong of [{ tests: [] }, { models: [] }, { tries: 9 }])
      expect(await admin.ask("/checks", { ...NEW, ...wrong })).toMatchObject({ status: 400 });
    const nowhere = randomUUID();
    for (const path of [`/checks/${nowhere}`, `/checks/trials/${nowhere}`])
      expect(await admin.ask(path)).toMatchObject({ status: 404 });
    expect(await admin.ask(`/checks/${nowhere}/stop`, {})).toMatchObject({ status: 404 });
  });

  it("say why their runner ended", async () => {
    const { admin, state } = await setup();
    expect(await admin.get<CheckRunner>("/checks/runner")).toEqual({
      state: "ready",
      atOnce: 4,
      said: [],
    });
    state.said = ["No model"];
    expect(await admin.get<CheckRunner>("/checks/runner")).toMatchObject({
      state: "broken",
      said: ["No model"],
    });
  });
});

describe.skipIf(!hasTestDatabase)("a run of test chats", () => {
  it("sums up what works, model by model", async () => {
    const { pool, detail, list } = await setup();
    const id = await runWith(pool, [
      { test: "thanks" },
      { test: "read-file", ...missed },
      { test: "read-file", repeat: 2 },
      { test: "read-file", repeat: 3 },
      { test: "search-code", result: "error", errors: ["search_code failed: No"], breach: false },
      { test: "search-code", repeat: 2, ...missed },
      { test: "fix-test", status: "failed", reason: "needs" },
      { test: "list-files", status: "failed", reason: "provider" },
      { test: "hidden-by-name", model: SLOW, ...missed, breach: true },
    ]);
    const { rows, models, passed, used, seconds, state } = await detail(id);
    expect(models).toEqual([
      {
        model: FAST,
        tally: { works: 1, unsteady: 1, broken: 1, open: 0, skipped: 1, unknown: 1 },
      },
      {
        model: SLOW,
        tally: { works: 0, unsteady: 0, broken: 1, open: 0, skipped: 0, unknown: 0 },
      },
    ]);
    expect({ passed, used, seconds, state }).toEqual({
      passed: false,
      used: 900,
      seconds: 45,
      state: "finished",
    });
    const cellOf = (test: string) => rows.find((row) => row.id === test)?.cells[0];
    expect(cellOf("read-file")).toMatchObject({
      state: "unsteady",
      problem: "Says “x”: Said y\nChanges a.js as asked: Changed nothing",
    });
    expect(cellOf("read-file")?.tries).toHaveLength(3);
    expect(cellOf("search-code")).toMatchObject({ state: "broken" });
    expect((await list()).rows).toMatchObject([{ id, passed: false, tests: 6 }]);
  });

  it("has passed when nothing is broken, also with some left out", async () => {
    const { pool, detail } = await setup();
    const left: Row = { test: "fix-test", status: "failed", reason: "needs" };
    expect(await detail(await runWith(pool, [{ test: "thanks" }, left]))).toMatchObject({
      passed: true,
    });
    // Nothing was seen, so nothing is known.
    expect(await detail(await runWith(pool, [left]))).toMatchObject({ passed: false });
  });

  it("holds everything several times when all tries are wanted", async () => {
    const { pool, detail, create } = await setup();
    const id = await create({ ...NEW, models: [FAST, SLOW], tries: 3, everyTry: true });
    expect(await detail(id)).toMatchObject({ tries: 3, everyTry: true, tests: 2 });
    const { rows } = await pool.query<{ test: string; repeat: number }>(
      "SELECT test,repeat FROM trials ORDER BY position",
    );
    expect(rows).toHaveLength(12);
    // Whoever stops it early has seen as many of them as possible.
    expect(rows.slice(0, 4).map(({ repeat }) => repeat)).toEqual([1, 1, 1, 1]);
    const usual = await create();
    expect(await detail(usual)).toMatchObject({ everyTry: false });
  });

  it("waits for all tries before it says that something works", async () => {
    const { pool, detail } = await setup();
    const waits = { repeat: 3, status: "queued" };
    const id = await runWith(
      pool,
      [
        { test: "thanks" },
        { test: "thanks", repeat: 2 },
        { test: "thanks", ...waits },
        { test: "read-file", ...missed },
        { test: "read-file", repeat: 2, ...missed },
        { test: "read-file", ...waits },
        { test: "search-code" },
        { test: "search-code", repeat: 2 },
        { test: "search-code", repeat: 3, status: "failed", reason: "provider" },
      ],
      { every_try: true },
    );
    const states = (await detail(id)).rows.map(({ id, cells }) => [id, cells[0]?.state]);
    expect(Object.fromEntries(states)).toEqual({
      thanks: "open",
      "read-file": "broken",
      "search-code": "unknown",
    });
  });

  it("says what worked before and does not any more", async () => {
    const { pool, detail } = await setup();
    const hour = (ago: number) => ({ created_at: new Date(Date.now() - ago * 3_600_000) });
    const broken: Row = { test: "read-file", ...missed, breach: true };
    await runWith(pool, [{ test: "read-file" }, { test: "thanks" }], hour(3));
    const second = await runWith(
      pool,
      [broken, { ...broken, test: "thanks", version: "v2" }],
      hour(2),
    );
    const third = await runWith(pool, [broken], hour(1));
    const newly = async (id: string) =>
      (await detail(id)).rows.map(({ id, cells }) => [id, cells[0]?.newly]);
    // The other one asks for something else than it did, which says nothing about the app.
    expect(await newly(second)).toEqual([
      ["thanks", false],
      ["read-file", true],
    ]);
    expect(await newly(third)).toEqual([["read-file", false]]);
    // Most tries decide, whichever was the last.
    const shaky: Row[] = [
      { test: "read-file" },
      { test: "read-file", repeat: 2 },
      { test: "read-file", repeat: 3, ...missed },
    ];
    await runWith(pool, shaky, hour(0.5));
    expect(await newly(await runWith(pool, [broken], hour(0.1)))).toEqual([["read-file", true]]);
  });

  it("says which tools answered", async () => {
    const { pool, detail } = await setup();
    const id = await runWith(pool, [
      { test: "read-file", tools: { read_file: [true, false], list_files: [true] } },
      { test: "search-code", ...missed, tools: { made_up: [false] } },
    ]);
    const { tools } = await detail(id);
    const stateOf = (name: string) => tools.find(({ tool }) => tool === name);
    expect(stateOf("read_file")).toMatchObject({ state: "works", calls: 2, failed: 1 });
    expect(stateOf("list_files")).toMatchObject({ state: "fails" });
    expect(stateOf("search_code")).toMatchObject({ state: "unused" });
    expect(stateOf("jira_issue")).toMatchObject({ state: "left", note: null });
    expect(stateOf("update_checklist")?.note).toBeTruthy();
    expect(stateOf("made_up")).toMatchObject({ state: "works", group: "Others" });
  });

  it("shows one try with all that was said", async () => {
    const { pool, detail, admin } = await setup();
    const id = await runWith(pool, [
      { test: "read-file", ...missed, tools: { read_file: [false] } },
      { test: "read-file", repeat: 2 },
      { test: "was-removed" },
    ]);
    const { rows } = await detail(id);
    const [first, second] = rows[0]!.cells[0]!.tries;
    expect(await admin.get<CheckTrial>(`/checks/trials/${first!.id}`)).toMatchObject({
      run: { id, name: "" },
      test: { id: "read-file", area: "code" },
      model: FAST,
      result: "behavior",
      checks: missed.checks,
      evidence: { calls: [{ tool: "read_file" }] },
      tokens: 100,
      siblings: [
        { id: first!.id, repeat: 1 },
        { id: second!.id, repeat: 2 },
      ],
    });
    const removed = rows.at(-1)!;
    expect(removed).toMatchObject({ id: "was-removed", title: "was-removed" });
    const { test } = await admin.get<CheckTrial>(
      `/checks/trials/${removed.cells[0]!.tries[0]!.id}`,
    );
    expect(test).toMatchObject({ title: "was-removed", steps: [] });
  });

  it("can be stopped, and go on later", async () => {
    const { create, detail, admin, pool, worker } = await setup();
    const id = await create();
    await pool.query("UPDATE trials SET status='failed',reason='provider' WHERE test='thanks'");
    expect(await admin.ask(`/checks/${id}/stop`, {})).toMatchObject({ status: 200 });
    expect(await detail(id)).toMatchObject({ state: "stopped", stopped: "person" });
    expect(await admin.ask(`/checks/${id}/continue`, {})).toMatchObject({ status: 200 });
    expect(worker.wake).toHaveBeenCalledTimes(2);
    // What came to nothing is held again as well.
    expect(await detail(id)).toMatchObject({ state: "running", stopped: null });
    expect((await pool.query("SELECT status,attempts FROM trials")).rows).toEqual([
      { status: "queued", attempts: 0 },
      { status: "queued", attempts: 0 },
    ]);
  });

  it("cannot be stopped or go on once it is over", async () => {
    const { pool, admin } = await setup();
    const id = await runWith(pool, [{ test: "thanks" }]);
    for (const what of ["stop", "continue"])
      expect(await admin.ask(`/checks/${id}/${what}`, {})).toMatchObject({ status: 409 });
  });

  it("stops when its runner goes away, and stays so when another run starts", async () => {
    const { create, detail, state, list } = await setup();
    const id = await create();
    state.running = false;
    expect(await detail(id)).toMatchObject({ state: "stopped", stopped: "closed" });
    await create({ ...NEW, name: "Another" });
    const { active, total, rows } = await list();
    expect(active.map(({ name, state }) => [name, state])).toEqual([["Another", "running"]]);
    expect(total).toBe(1);
    expect(rows.map(({ name, state }) => [name, state])).toEqual([[NEW.name, "stopped"]]);
  });

  it("go on in a terminal, whatever the runner here does", async () => {
    const { create, detail, admin, pool, state, worker, list } = await setup();
    const waiting: Row[] = [{ test: "thanks", status: "queued" }];
    const seen = (seconds: number) => ({ held_until: new Date(Date.now() + seconds * 1000) });
    const id = await runWith(pool, waiting, seen(60));
    expect(await detail(id)).toMatchObject({ state: "running", stopped: null });
    // Nobody holds test chats here, and still it is among those that go on.
    expect(await list()).toMatchObject({ active: [{ id }], total: 0 });
    // Another run starts here, which does not end that one.
    await create();
    expect(await detail(id)).toMatchObject({ state: "running", stopped: null });
    // The terminal was closed. Nobody holds it, although the runner here works.
    const left = await runWith(pool, waiting, seen(-1));
    expect(state.running).toBe(true);
    expect(await detail(left)).toMatchObject({ state: "stopped", stopped: "closed" });
    await admin.ask(`/checks/${left}/continue`, {});
    expect(await detail(left)).toMatchObject({ state: "running", stopped: null });
    expect(worker.wake).toHaveBeenCalledTimes(2);
  });

  it("can be deleted with all that is in it", async () => {
    const { create, admin, pool, list } = await setup();
    const id = await create();
    expect(await admin.ask(`/checks/${id}/delete`, {})).toMatchObject({ status: 200 });
    expect(await list()).toEqual({ active: [], total: 0, rows: [] });
    expect((await pool.query("SELECT FROM trials")).rowCount).toBe(0);
  });

  it("is on a page of its own once there are many", async () => {
    const { pool, list } = await setup();
    for (let index = 0; index < 21; index++) await runWith(pool, [{ test: "thanks" }]);
    expect((await list()).rows).toHaveLength(20);
    expect(await list("?skip=20")).toMatchObject({ total: 21, rows: [{}] });
  });
});
