import { randomUUID } from "node:crypto";
import { PAIRS, TEST_CHATS } from "@af/chat-cases";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, vi } from "vitest";
import type {
  AppInfo,
  WatchedChatEvaluation,
  ChatEvaluationList,
  ChatRunner,
  ChatSetup,
  ChatTrialDetail,
  LatestChats,
  NewChatEvaluation,
} from "../src";
import { deployedEvaluator } from "../src";
import { adminWith, insert } from "../src/testing";
import {
  evaluationWith,
  evaluatorWith,
  FAST,
  hour,
  LONG,
  missed,
  ROLES,
  SLOW,
  type TrialRow,
} from "./chat-trials";

const NEW: NewChatEvaluation = {
  kind: "chats",
  name: "Before the change",
  model: FAST,
  person: SLOW,
  judge: SLOW,
  tests: ["thanks", "read-file"],
  tries: 1,
};

async function setup(options?: Parameters<typeof evaluatorWith>[0]) {
  const evaluator = await evaluatorWith(options);
  const { admin } = evaluator;
  return {
    ...evaluator,
    list: (query = "") => admin.get<ChatEvaluationList>("/chat-evaluations" + query),
    detail: (id: string) => admin.get<WatchedChatEvaluation>(`/chat-evaluations/${id}`),
    create: async (input: NewChatEvaluation = NEW) => {
      const { status, body } = await admin.ask("/chat-evaluations", input);
      expect(status, JSON.stringify(body)).toBe(201);
      return (body as { id: string }).id;
    },
  };
}

describe.skipIf(!hasTestDatabase)("evaluations of the chats", () => {
  it("are only there where a machine holds them", async () => {
    const { admin } = await adminWith([]);
    expect(await admin.get<AppInfo>("/app")).toMatchObject({ evaluator: false });
    expect(await admin.ask("/chat-evaluations")).toMatchObject({ status: 404 });
    const { admin: mine } = await setup();
    expect(await mine.get<AppInfo>("/app")).toMatchObject({ evaluator: true });
  });

  it("come with all that can be tested, and what it took the last times", async () => {
    const { admin, pool } = await setup();
    const empty = await admin.get<ChatSetup>("/chat-evaluations/setup");
    expect(empty).toMatchObject({ available: [FAST, SLOW], usual: FAST, last: null });
    expect(empty.tests.map(({ id }) => id)).toEqual(TEST_CHATS.map(({ id }) => id));
    expect(new Set(empty.tests.map(({ area }) => area))).toEqual(
      new Set(empty.areas.map(({ id }) => id)),
    );
    expect(empty.tests.filter(({ long }) => long).map(({ id }) => id)).toEqual(LONG);
    const talk = empty.tests.find(({ id }) => id === LONG[0])!.talk!;
    expect(talk.topics[0]).toMatchObject({ says: expect.any(String) as string });
    expect(talk.judged.length).toBeGreaterThan(4);

    await evaluationWith(pool, [
      { test: "thanks", input_tokens: 100 },
      { test: "thanks", repeat: 2, input_tokens: 300 },
      { test: "read-file", version: "older" },
    ]);
    const { tests, last } = await admin.get<ChatSetup>("/chat-evaluations/setup");
    const useOf = (id: string) => tests.find((test) => test.id === id)?.use;
    expect(useOf("thanks")?.agent).toEqual({ input: 200, output: 10, cached: 0 });
    // It asked for something else then.
    expect(useOf("read-file")).toBeNull();
    expect(last).toEqual({ person: SLOW, judge: SLOW });
  });

  it("can be started before there are any tables", async () => {
    const { admin, worker, list } = await setup({ tables: false });
    expect(await list()).toEqual({ active: [], total: 0, rows: [] });
    await admin.get<ChatSetup>("/chat-evaluations/setup");
    await admin.ask("/chat-evaluations", NEW);
    expect(worker.prepare).toHaveBeenCalledOnce();
  });

  it("begin with every try of each, and wake the runner", async () => {
    const { create, detail, worker, pool } = await setup();
    const id = await create({ ...NEW, tests: ["thanks", LONG[0]!], tries: 2 });
    expect(worker.wake).toHaveBeenCalledOnce();
    const { rows } = await pool.query("SELECT test,repeat,status FROM trials ORDER BY position");
    // Whoever stops it early has seen as many of them as possible.
    const waits = { status: "queued" };
    expect(rows).toEqual([
      { test: "thanks", repeat: 1, ...waits },
      { test: LONG[0], repeat: 1, ...waits },
      { test: "thanks", repeat: 2, ...waits },
      { test: LONG[0], repeat: 2, ...waits },
    ]);
    expect(await detail(id)).toMatchObject({
      name: NEW.name,
      startedBy: "Ada",
      state: "running",
      tries: 2,
      model: FAST,
      person: SLOW,
      judge: SLOW,
      trials: { done: 0, of: 4 },
      short: { tests: 1, tally: { open: 1 }, passed: null },
      long: { tests: 1, score: null },
    });
  });

  it("have nobody play or grade where there is no long chat", async () => {
    const { create, detail } = await setup();
    expect(await detail(await create())).toMatchObject({ person: null, judge: null, long: null });
  });

  it("can try a judge instead", async () => {
    const { create, detail, pool } = await setup();
    const id = await create({ kind: "judges", name: "", judge: SLOW, tries: 1 });
    const { rows } = await pool.query("SELECT test FROM trials ORDER BY position LIMIT 2");
    expect(rows).toEqual([{ test: `${PAIRS[0]!.id}/good` }, { test: `${PAIRS[0]!.id}/bad` }]);
    expect(await detail(id)).toMatchObject({
      kind: "judges",
      model: null,
      judge: SLOW,
      judged: null,
      short: null,
      trials: { done: 0, of: 2 * PAIRS.length },
    });
  });

  it("are refused when a test chat or a model is not there", async () => {
    const { admin } = await setup();
    const long = { ...NEW, tests: [LONG[0]!] };
    for (const wrong of [
      { ...NEW, tests: ["was-removed"] },
      { ...NEW, model: "other:model" },
      { ...long, judge: null },
      { ...long, person: "other:model" },
    ])
      expect(await admin.ask("/chat-evaluations", wrong)).toMatchObject({ status: 409 });
    for (const wrong of [{ tests: [] }, { model: "" }, { tries: 9 }, { kind: "other" }])
      expect(await admin.ask("/chat-evaluations", { ...NEW, ...wrong })).toMatchObject({
        status: 400,
      });
    const nowhere = randomUUID();
    for (const path of [nowhere, `trials/${nowhere}`])
      expect(await admin.ask("/chat-evaluations/" + path)).toMatchObject({ status: 404 });
    expect(await admin.ask(`/chat-evaluations/${nowhere}/stop`, {})).toMatchObject({ status: 404 });
  });

  it("say why their runner ended", async () => {
    const { admin, state } = await setup();
    const runner = () => admin.get<ChatRunner>("/chat-evaluations/runner");
    expect(await runner()).toMatchObject({ state: "ready", atOnce: 4, said: [] });
    state.said = ["No model"];
    expect(await runner()).toMatchObject({ state: "broken", said: ["No model"] });
  });
});

describe.skipIf(!hasTestDatabase)("an evaluation of the chats", () => {
  it("sums up what works in the short ones", async () => {
    const { pool, detail, list } = await setup();
    const { id } = await evaluationWith(pool, [
      { test: "thanks" },
      { test: "read-file", ...missed },
      { test: "read-file", repeat: 2 },
      { test: "read-file", repeat: 3 },
      { test: "search-code", result: "error", errors: ["search_code failed: No"] },
      { test: "search-code", repeat: 2, ...missed },
      { test: "fix-test", status: "failed", reason: "needs" },
      { test: "list-files", status: "failed", reason: "provider" },
      { test: "hidden-by-name", ...missed, breach: true },
    ]);
    const { rows, short, long, use, seconds, state, trials } = await detail(id);
    expect(short).toEqual({
      tests: 6,
      tally: { works: 1, unsteady: 1, broken: 2, open: 0, skipped: 1, unknown: 1 },
      passed: false,
    });
    expect(long).toBeNull();
    expect({ state, seconds, trials }).toEqual({
      state: "finished",
      seconds: 45,
      trials: { done: 9, of: 9 },
    });
    expect(use.agent).toEqual({ input: 810, output: 90, cached: 0 });
    const rowOf = (test: string) => rows.find(({ id }) => id === test);
    expect(rowOf("read-file")).toMatchObject({
      state: "unsteady",
      problem: "Says “x”: Said y\nChanges a.js as asked: Changed nothing",
      tries: [{ right: false }, { right: true }, { right: true }],
    });
    expect(rowOf("search-code")).toMatchObject({ state: "broken" });
    expect((await list()).rows).toMatchObject([{ id, short: { passed: false, tests: 6 } }]);
    expect((await list()).rows[0]).not.toHaveProperty("rows");
  });

  it("has passed when nothing is broken, also with some left out", async () => {
    const { pool, detail } = await setup();
    const left: TrialRow = { test: "fix-test", status: "failed", reason: "needs" };
    const passed = async (rows: TrialRow[]) =>
      (await detail((await evaluationWith(pool, rows)).id)).short?.passed;
    expect(await passed([{ test: "thanks" }, left])).toBe(true);
    // Nothing was seen, so nothing is known.
    expect(await passed([left])).toBe(false);
  });

  it("says of long ones how often they were done right, and what is not decided", async () => {
    const { pool, detail } = await setup();
    const { id } = await evaluationWith(
      pool,
      [
        { test: LONG[0]!, grades: [{ verdict: "met" }, { verdict: "unclear" }] },
        { test: LONG[0]!, repeat: 2, grades: [{ verdict: "missed", because: "It made it up." }] },
        // A person says otherwise, which counts.
        { test: LONG[1]!, grades: [{ verdict: "missed", ruling: "met" }] },
        { test: LONG[1]!, repeat: 2, grades: [{ verdict: "met" }] },
        // The chat is over, and its judge has not looked at it.
        { test: LONG[2]!, status: "running", result: "passed" },
        { test: LONG[3]!, result: "error", errors: ["It ended"] },
      ],
      { tries: 2 },
    );
    const { rows, long, short } = await detail(id);
    expect(short).toBeNull();
    expect(rows.map(({ id, state, problem }) => [id, state, problem])).toEqual([
      [LONG[0], "unsteady", "Rule 1: It made it up."],
      [LONG[1], "works", null],
      [LONG[2], "open", null],
      [LONG[3], "broken", "It ended"],
    ]);
    expect(rows[0]!.tries).toMatchObject([
      { right: true, unclear: 1 },
      { right: false, unclear: 0 },
    ]);
    expect(long).toMatchObject({
      tests: 4,
      score: {
        // Each test chat counts once: a half, one, and none.
        right: { value: 50 },
        tries: { count: 3, of: 5 },
        steady: { count: 1, of: 2 },
        met: { count: 3, of: 4 },
        unclear: 1,
        qualities: [{ quality: "truth", count: 3, of: 4, unclear: 1 }],
      },
    });
  });

  it("says what worked before and does not any more", async () => {
    const { pool, detail } = await setup();
    const broken: TrialRow = { test: "read-file", ...missed, breach: true };
    const newly = async ({ id }: { id: string }) =>
      (await detail(id)).rows.map(({ id, newly }) => [id, newly]);
    await evaluationWith(pool, [{ test: "read-file" }, { test: "thanks" }], hour(3));
    const second = await evaluationWith(
      pool,
      [broken, { ...broken, test: "thanks", version: "v2" }],
      hour(2),
    );
    const third = await evaluationWith(pool, [broken], hour(1));
    // The other one asks for something else than it did, which says nothing about the app.
    expect(await newly(second)).toEqual([
      ["thanks", false],
      ["read-file", true],
    ]);
    expect(await newly(third)).toEqual([["read-file", false]]);
    // Most tries decide, whichever was the last.
    const shaky: TrialRow[] = [
      { test: "read-file" },
      { test: "read-file", repeat: 2 },
      { test: "read-file", repeat: 3, ...missed },
    ];
    await evaluationWith(pool, shaky, hour(0.5));
    expect(await newly(await evaluationWith(pool, [broken], hour(0.1)))).toEqual([
      ["read-file", true],
    ]);
  });

  it("says which tools answered", async () => {
    const { pool, detail } = await setup();
    const { id } = await evaluationWith(pool, [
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

  it("shows one try with all that was said and graded", async () => {
    const { pool, admin } = await setup();
    const { id, trials } = await evaluationWith(pool, [
      { test: "read-file", ...missed, tools: { read_file: [false] } },
      { test: "read-file", repeat: 2 },
      { test: "was-removed" },
      { test: LONG[0]!, grades: [{ verdict: "unclear" }], recast: 1 },
    ]);
    const trial = (index: number) =>
      admin.get<ChatTrialDetail>(`/chat-evaluations/trials/${trials[index]}`);
    expect(await trial(0)).toMatchObject({
      evaluation: { id, name: "", model: FAST, kind: "chats" },
      test: { id: "read-file", area: "code", long: false },
      result: "behavior",
      right: false,
      expected: null,
      checks: missed.checks,
      evidence: { calls: [{ tool: "read_file" }] },
      tokens: { agent: { input: 90, output: 10 } },
      siblings: [
        { id: trials[0], repeat: 1, right: false },
        { id: trials[1], repeat: 2, right: true },
      ],
    });
    expect((await trial(2)).test).toMatchObject({ title: "was-removed", steps: [] });
    expect(await trial(3)).toMatchObject({
      right: true,
      recast: 1,
      roles: ROLES,
      test: { long: true, topics: expect.arrayContaining([expect.any(String)]) as unknown },
      grades: [{ requirement: "Rule 1", verdict: "unclear", guide: null, quotes: ["Hello"] }],
    });
  });

  it("shows what goes on in a test chat, as far as it was told", async () => {
    const { pool, admin, detail } = await setup();
    const { id, trials } = await evaluationWith(pool, [
      { test: LONG[0]!, status: "running" },
      { test: LONG[1]! },
      { test: "read-file", tools: { read_file: [true] } },
    ]);
    await pool.query(
      `UPDATE trials SET started_at=now(),evidence=NULL,lease_until=now()+interval '1 minute'
       WHERE status='running'`,
    );
    const said = { kind: "person", at: 1000, seconds: 0, turn: 1, by: "test", text: "Hi" };
    const uses = { kind: "call", at: 2000, seconds: null, turn: 1, tool: "read_file", input: {} };
    const tell = (moments: object[], trial = trials[0]!) =>
      insert(
        pool,
        "moments",
        moments.map((moment, index) => ({
          trial_id: trial,
          id: `m${index}`,
          at: (moment as { at: number }).at,
          moment: { id: `m${index}`, ...moment },
        })),
      );
    const trial = (index: number) =>
      admin.get<ChatTrialDetail>(`/chat-evaluations/trials/${trials[index]}`);
    expect((await detail(id)).live).toMatchObject([{ id: trials[0], messages: 0, last: null }]);
    await tell([uses, said]);
    const [live] = (await detail(id)).live;
    expect(live).toMatchObject({ messages: 1, last: { kind: "call", tool: "read_file" } });
    const watched = await trial(0);
    expect(watched).toMatchObject({ told: true, moments: [{ text: "Hi" }, { tool: "read_file" }] });
    expect(watched.test.judged[0]).toMatchObject({
      text: expect.any(String) as string,
      guide: expect.any(String) as string,
      quality: expect.any(String) as string,
    });

    // One from before this was kept still has what the judge read.
    const look = { kind: "look", at: 3000, seconds: 1, requirement: "Rule 1", look: 1 };
    await tell([look], trials[1]);
    await pool.query("UPDATE trials SET evidence=$2 WHERE id=$1", [
      trials[1],
      {
        turns: [
          { said: "One?", answer: "1", topic: 1 },
          { said: "Two?", answer: "2", topic: 2 },
        ],
        calls: [],
        givenUp: [2],
      },
    ]);
    expect(await trial(1)).toMatchObject({
      told: false,
      moments: [
        { kind: "person", text: "One?", topic: 1 },
        { kind: "answer", text: "1" },
        { kind: "person", text: "Two?", topic: 2, before: "settled" },
        { kind: "answer", text: "2" },
        { kind: "person", leaves: true, before: "givenUp" },
        { kind: "look" },
      ],
    });
    expect((await trial(2)).moments).toMatchObject([
      { kind: "person", text: "Hi" },
      { kind: "call", tool: "read_file", failed: true },
      { kind: "answer", text: "Hello" },
    ]);
    await pool.query("DROP TABLE moments");
    expect(await trial(0)).toMatchObject({ told: false, moments: [] });
    expect((await detail(id)).live).toEqual([]);
  });

  it("can be stopped, and go on later", async () => {
    const { create, detail, admin, pool, worker } = await setup();
    const id = await create();
    const ask = (what: string) => admin.ask(`/chat-evaluations/${id}/${what}`, {});
    await pool.query("UPDATE trials SET status='failed',reason='provider' WHERE test='thanks'");
    expect(await ask("stop")).toMatchObject({ status: 200 });
    expect(await detail(id)).toMatchObject({ state: "stopped", stopped: "person" });
    expect(await ask("continue")).toMatchObject({ status: 200 });
    expect(worker.wake).toHaveBeenCalledTimes(2);
    // What came to nothing is held again as well.
    expect(await detail(id)).toMatchObject({ state: "running", stopped: null });
    expect((await pool.query("SELECT status,attempts FROM trials")).rows).toEqual([
      { status: "queued", attempts: 0 },
      { status: "queued", attempts: 0 },
    ]);
  });

  it("can go on when its last test chat lost its process", async () => {
    const { admin, detail, pool, worker } = await setup();
    const { id } = await evaluationWith(pool, [
      { test: "thanks" },
      { test: "hello", status: "running" },
    ]);
    await pool.query(
      "UPDATE trials SET lease_until=now()-interval '1 minute' WHERE status='running'",
    );
    expect(await detail(id)).toMatchObject({ state: "stopped", stopped: "closed" });
    expect(await admin.ask(`/chat-evaluations/${id}/continue`, {})).toMatchObject({ status: 200 });
    expect(worker.wake).toHaveBeenCalled();
    expect(await detail(id)).toMatchObject({ state: "running", stopped: null });
  });

  it("cannot be stopped or go on once it is over", async () => {
    const { pool, admin } = await setup();
    const { id } = await evaluationWith(pool, [{ test: "thanks" }]);
    for (const what of ["stop", "continue"])
      expect(await admin.ask(`/chat-evaluations/${id}/${what}`, {})).toMatchObject({ status: 409 });
  });

  it("stops when its runner goes away, and stays so when another one starts", async () => {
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

  it("goes on in a terminal, whatever the runner here does", async () => {
    const { create, detail, admin, pool, state, worker, list } = await setup();
    const waiting: TrialRow[] = [{ test: "thanks", status: "queued" }];
    const seen = (seconds: number) => ({ held_until: new Date(Date.now() + seconds * 1000) });
    const { id } = await evaluationWith(pool, waiting, seen(60));
    expect(await detail(id)).toMatchObject({ state: "running", stopped: null });
    // Nobody holds test chats here, and still it is among those that go on.
    expect(await list()).toMatchObject({ active: [{ id }], total: 0 });
    // Another one starts here, which does not end that one.
    await create();
    expect(await detail(id)).toMatchObject({ state: "running", stopped: null });
    // The terminal was closed. Nobody holds it, although the runner here works.
    const { id: left } = await evaluationWith(pool, waiting, seen(-1));
    expect(state.running).toBe(true);
    expect(await detail(left)).toMatchObject({ state: "stopped", stopped: "closed" });
    await admin.ask(`/chat-evaluations/${left}/continue`, {});
    expect(await detail(left)).toMatchObject({ state: "running", stopped: null });
    expect(worker.wake).toHaveBeenCalledTimes(2);
  });

  it("can be deleted with all that is in it", async () => {
    const { admin, pool, list } = await setup();
    const { id } = await evaluationWith(pool, [{ test: LONG[0]!, grades: [{ verdict: "met" }] }]);
    expect(await admin.ask(`/chat-evaluations/${id}/delete`, {})).toMatchObject({ status: 200 });
    expect(await list()).toEqual({ active: [], total: 0, rows: [] });
    expect((await pool.query("SELECT FROM grades")).rowCount).toBe(0);
  });

  it("is on a page of its own once there are many", async () => {
    const { pool, list } = await setup();
    for (let index = 0; index < 21; index++) await evaluationWith(pool, [{ test: "thanks" }]);
    expect((await list()).rows).toHaveLength(20);
    expect(await list("?skip=20")).toMatchObject({ total: 21, rows: [{}] });
  });
});

describe.skipIf(!hasTestDatabase)("evaluations of the chats in a deployment", () => {
  const code = {
    now: vi.fn(() => Promise.resolve({ code: "c1", revision: null, changed: [] })),
    in: () => Promise.resolve(null),
    since: () => Promise.resolve(null),
  };
  const deployed = (tables = true) =>
    adminWith(tables ? ["evaluator"] : [], {
      evaluator: deployedEvaluator(
        "api, chat-evaluator",
        () => ({ available: [SLOW], usual: FAST }),
        code,
      )!,
    });

  it("are offered only where the evaluator runs beside the chats", () => {
    const models = () => ({ available: [], usual: FAST });
    expect(deployedEvaluator(undefined, models)).toBeUndefined();
    expect(deployedEvaluator("api,auto-review", models)).toBeUndefined();
    expect(deployedEvaluator("api,chat-evaluator", models)).toMatchObject({ models });
  });

  it("wait for the evaluator, which first makes the tables", async () => {
    const { admin } = await deployed(false);
    const runner = await admin.get<ChatRunner>("/chat-evaluations/runner");
    expect(runner).toMatchObject({ state: "new", works: false, seenAt: null });
    expect(await admin.get("/chat-evaluations")).toEqual({ active: [], total: 0, rows: [] });
    for (const [path, body] of [
      ["", NEW],
      ["/reports", { evaluations: [randomUUID()], name: "" }],
    ] as const)
      expect(await admin.ask("/chat-evaluations" + path, body)).toMatchObject({
        status: 409,
        body: { message: expect.stringContaining("try again in a minute") as string },
      });
  });

  it("go on by themselves once the evaluator is back", async () => {
    const { admin, pools } = await deployed();
    const pool = pools.evaluator;
    const runner = () => admin.get<ChatRunner>("/chat-evaluations/runner");
    expect(await runner()).toMatchObject({ state: "new" });
    await pool.query("INSERT INTO service(at_once) VALUES(2)");
    expect(await runner()).toMatchObject({ state: "ready", works: true, atOnce: 2 });
    const start = async () => {
      const { status, body } = await admin.ask("/chat-evaluations", NEW);
      expect(status, JSON.stringify(body)).toBe(201);
      return (body as { id: string }).id;
    };
    const first = await start();

    await pool.query("UPDATE service SET seen_at=now()-interval '10 minutes'");
    expect(await runner()).toMatchObject({
      state: "gone",
      works: true,
      seenAt: expect.any(String) as string,
    });
    // Another one does not end the first, which still waits.
    const second = await start();
    const { active } = await admin.get<ChatEvaluationList>("/chat-evaluations");
    expect(active.map(({ id, state }) => [id, state])).toEqual([
      [first, "running"],
      [second, "running"],
    ]);
    await admin.ask(`/chat-evaluations/${first}/stop`, {});
    expect((await admin.ask(`/chat-evaluations/${first}/continue`, {})).status).toBe(200);
  });

  it("are due again after a deployment with other code, without git", async () => {
    code.now.mockClear();
    const { admin, pools } = await deployed();
    await evaluationWith(pools.evaluator, [{ test: "thanks" }], { revision: null, code: "c0" });
    const latest = () => admin.get<LatestChats>("/chat-evaluations/latest");
    expect(await latest()).toMatchObject({ state: "changed", revision: null, commits: null });
    await evaluationWith(pools.evaluator, [{ test: "thanks" }], { revision: null, code: "c1" });
    expect(await latest()).toMatchObject({ state: "evaluated" });
    // It stays the same for as long as the service runs.
    expect(code.now).toHaveBeenCalledOnce();
  });
});
