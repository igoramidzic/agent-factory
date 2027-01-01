import { hasTestDatabase } from "@af/db/testing";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import type {
  EvaluationDetail,
  EvaluationList,
  Instruction,
  InstructionsDetail,
  InstructionsVersion,
  KnownVersion,
  Setup,
} from "../src";
import { changesBetween } from "../src/review-evaluations/instructions";
import { adminWith, insert } from "../src/testing";
import { evaluationWith, settingsRow } from "./review-trials";

const prompt = (text: string, name = "Finding problems"): Instruction => ({
  kind: "prompt",
  name,
  text,
});
const tool = (name: string, text = "Reads."): Instruction => ({ kind: "tool", name, text });

const DAY = 86_400_000;
/** What auto review keeps of its instructions, so many days ago. */
const kept = (pool: pg.Pool, rows: Record<string, { days: number; parts: Instruction[] }>) =>
  insert(
    pool,
    "instructions",
    Object.entries(rows).map(([version, { days, parts }]) => ({
      version,
      kind: version.startsWith("j") ? "judge" : "reviewer",
      parts,
      since: new Date(Date.now() - days * DAY).toISOString(),
    })),
  );
const THREE = {
  r1: { days: 30, parts: [prompt("Find bugs.\nBe brief."), tool("read_file")] },
  r2: { days: 20, parts: [prompt("Find all bugs.\nBe brief."), tool("read_file")] },
  r3: { days: 10, parts: [prompt("Find all bugs."), tool("read_file"), tool("search")] },
};

async function setup() {
  const { admin, pools } = await adminWith(["reviews"]);
  const pool = pools.reviews;
  await settingsRow(pool);
  await pool.query("UPDATE settings SET reviewer_version='r3',judge_version='j1'");
  return {
    pool,
    ask: admin.ask,
    get: <T>(path: string) => admin.get<T>(path),
    list: () => admin.get<InstructionsVersion[]>("/evaluations/instructions"),
    detail: (version: string, against?: string) =>
      admin.get<InstructionsDetail>(
        `/evaluations/instructions/${version}${against ? `?against=${against}` : ""}`,
      ),
  };
}

describe("what changed in the instructions", () => {
  it("is told part by part, with the lines", () => {
    const changes = changesBetween(
      [prompt("Find bugs.\nBe brief."), prompt("Same.", "Checking"), tool("grep")],
      [
        prompt("Find all bugs.\nBe brief."),
        prompt("Same.", "Checking"),
        tool("search", "Finds.\nFast."),
      ],
    );
    expect(changes.map(({ kind, name, change, lines }) => [kind, name, change, lines])).toEqual([
      ["prompt", "Finding problems", "changed", { added: 1, removed: 1 }],
      ["tool", "search", "added", { added: 2, removed: 0 }],
      ["tool", "grep", "removed", { added: 0, removed: 1 }],
    ]);
    expect(changes[0]!.diff.filter(({ old, new: now }) => old || now)).toEqual([
      { old: 1, new: null, text: "-Find bugs.", marks: [] },
      { old: null, new: 1, text: "+Find all bugs.", marks: [[6, 10]] },
      { old: 2, new: 2, text: " Be brief.", marks: [] },
    ]);
    expect(changesBetween([prompt("Same.")], [prompt("Same.")])).toEqual([]);
  });

  it("marks the words, unless most of them are others", () => {
    const wordsOf = (before: string, after: string) =>
      changesBetween([prompt(before)], [prompt(after)])[0]!.diff.flatMap(({ text, marks }) =>
        marks.map(([from, to]) => text[0]! + text.slice(from, to)),
      );
    const long = "Say what goes wrong, for whom and when, in two sentences at most.";
    expect(wordsOf(long, long.replace("two", "three"))).toEqual(["-two", "+three"]);
    // Words that move to the next line are no change of the words.
    expect(wordsOf(`${long}\nBe brief.`, `${long} Be kind.\nAnd stop.`)).toEqual([
      "-brief",
      "+kind",
      "+And stop.",
    ]);
    expect(wordsOf(long, "Look at the callers of whatever changed, and read their tests.")).toEqual(
      [],
    );
  });
});

describe.skipIf(!hasTestDatabase)("the versions of the instructions", () => {
  it("say which one is in use, what changed, and which evaluations tried them", async () => {
    const { pool, list } = await setup();
    await kept(pool, { ...THREE, j1: { days: 30, parts: [prompt("Grade.")] } });
    const old = await evaluationWith(pool, [{ reviewer_version: "r1" }], { created: -90 });
    const both = await evaluationWith(
      pool,
      [{ reviewer_version: "r1" }, { reviewer_version: "r2" }],
      { created: -60 },
    );
    const versions = await list();
    expect(versions.map(({ version, for: whom, inUse }) => [version, whom, inUse])).toEqual([
      ["r3", "reviewer", true],
      ["r2", "reviewer", false],
      // They are from the same day, and a judge is another matter.
      ["r1", "reviewer", false],
      ["j1", "judge", true],
    ]);
    const [third, second, first, judge] = versions;
    expect(third).toMatchObject({
      lost: false,
      evaluations: [],
      changes: [
        { kind: "prompt", change: "changed", lines: { added: 0, removed: 1 } },
        { kind: "tool", name: "search", change: "added" },
      ],
    });
    expect(second!.evaluations).toMatchObject([{ id: both.id, finished: true }]);
    expect(first).toMatchObject({
      changes: null,
      evaluations: [
        { id: both.id, instructions: { reviewer: ["r1", "r2"], judge: ["j1"] } },
        { id: old.id, model: "small", effort: "low" },
      ],
    });
    expect(judge).toMatchObject({ changes: null, evaluations: { length: 2 } });
  });

  it("can be compared with any other, and not only with the one before", async () => {
    const { pool, detail, ask } = await setup();
    await kept(pool, { ...THREE, j1: { days: 30, parts: [prompt("Grade.")] } });
    const usual = await detail("r3");
    expect(usual).toMatchObject({
      version: "r3",
      inUse: true,
      parts: THREE.r3.parts,
      against: { version: "r2", changes: [{ name: "Finding problems" }, { name: "search" }] },
      others: [
        { version: "r2", inUse: false },
        { version: "r1", inUse: false },
      ],
    });
    const { against } = await detail("r3", "r1");
    expect(against).toMatchObject({ version: "r1", changes: { length: 2 } });
    expect(against!.changes[0]!.lines).toEqual({ added: 1, removed: 2 });
    // Also with one that came later. Then it says what that one took back.
    expect((await detail("r1", "r3")).against).toMatchObject({
      version: "r3",
      changes: [{ change: "changed" }, { name: "search", change: "removed" }],
    });
    expect((await detail("r1")).against).toBeNull();
    // A judge is told other things altogether.
    expect((await detail("r3", "j1")).against).toBeNull();
    expect((await ask("/evaluations/instructions/r9")).status).toBe(404);
    expect((await ask("/evaluations/instructions/..%2Fx")).status).toBe(400);
  });

  it("are listed without their text where only the version is known", async () => {
    const { pool, get, list, detail } = await setup();
    await kept(pool, { r3: THREE.r3 });
    const used = { reviewer_version: "r0", judge_version: null };
    const { trials } = await evaluationWith(pool, [used, used], { created: -60 * 24 * 40 });
    await evaluationWith(pool, [used], { created: -60 });
    expect(trials).toHaveLength(2);
    // The text of this one was only kept later.
    await evaluationWith(pool, [{ reviewer_version: "r3", judge_version: null }], {
      created: -60 * 24 * 20,
    });
    expect(await list()).toMatchObject([
      { version: "r3", lost: false, changes: null },
      { version: "r0", lost: true, changes: null, evaluations: { length: 2 } },
    ]);
    // People go by the day on which there was the first evaluation with it.
    const known = await get<KnownVersion[]>("/evaluations/versions");
    expect(known).toMatchObject([
      { version: "r0", for: "reviewer" },
      { version: "r3", for: "reviewer" },
    ]);
    const days = known.map(({ since }) => (Date.now() - Date.parse(String(since))) / DAY);
    expect(days.map(Math.round)).toEqual([40, 20]);
    expect(await detail("r0")).toMatchObject({ parts: [], against: null });
    // Nobody can compare anything with it.
    expect(await detail("r3", "r0")).toMatchObject({ against: null, others: [] });
  });

  it("are on an evaluation, and on the form for a new one", async () => {
    const { pool, get } = await setup();
    const setupOf = async () => (await get<Setup>("/evaluations/setup")).instructions;
    expect(await setupOf()).toEqual({ version: "r3", evaluations: 0 });
    const twice = [{ reviewer_version: "r3" }, { reviewer_version: "r3" }];
    const { id } = await evaluationWith(pool, twice, { created: -90 });
    await evaluationWith(pool, [{ reviewer_version: "r2" }, ...twice], { created: -60 });
    expect(await setupOf()).toEqual({ version: "r3", evaluations: 2 });
    expect(await get<EvaluationDetail>(`/evaluations/${id}`)).toMatchObject({
      instructions: { reviewer: ["r3"], judge: ["j1"] },
    });
    const { rows } = await get<EvaluationList>("/evaluations");
    expect(rows.map(({ instructions }) => instructions.reviewer)).toEqual([["r2", "r3"], ["r3"]]);
    await pool.query("UPDATE settings SET reviewer_version=NULL");
    expect(await setupOf()).toBeNull();
  });

  it("are of another version as long as auto review has not made the tables for them", async () => {
    const { pool, ask } = await setup();
    await evaluationWith(pool, [{ reviewer_version: "r1" }], { created: -60 });
    await pool.query(
      `DROP TABLE instructions,targets;
       ALTER TABLE settings DROP COLUMN reviewer_version,DROP COLUMN judge_version`,
    );
    for (const path of ["instructions", "versions", "preview", "latest", "setup"])
      expect([path, await ask(`/evaluations/${path}`)]).toMatchObject([
        path,
        { status: 503, body: { area: "reviews", problem: "outdated" } },
      ]);
    // What was there before still shows.
    expect((await ask("/evaluations")).status).toBe(200);
  });

  it.each([
    ["have the name from before", "ALTER TABLE evaluations RENAME TO experiments"],
    ["have several models in one", "ALTER TABLE evaluations DROP COLUMN model"],
  ])("are of another version when they still %s, and not empty", async (_, before) => {
    const { pool, ask } = await setup();
    await pool.query(before);
    for (const path of ["", "/models", "/preview", "/latest", "/setup"])
      expect([path, await ask(`/evaluations${path}`)]).toMatchObject([
        path,
        { status: 503, body: { area: "reviews", problem: "outdated" } },
      ]);
  });
});
