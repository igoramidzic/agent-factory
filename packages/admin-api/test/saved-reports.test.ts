import { reviewCases } from "@af/review-cases";
import { hasTestDatabase } from "@af/db/testing";
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import type {
  ChatContent,
  ComparedMoreChats,
  ChatPreview,
  LatestChats,
  LatestReviews,
  Listed,
  ReviewPreview,
  ReviewReport,
  SavedReport,
} from "../src";
import { adminWith, insert } from "../src/testing";
import * as chats from "./chat-trials";
import { evaluationWith, settingsRow, type TrialRow } from "./review-trials";

const WITH_BUGS = reviewCases()
  .filter(({ size, group, bugs }) => size === null && group === "standard" && bugs.length)
  .slice(0, 8);

const reviews = (more: TrialRow = {}, but: (index: number) => TrialRow = () => ({})): TrialRow[] =>
  WITH_BUGS.map((test, index) => ({ test, found: test.bugs.length, ...more, ...but(index) }));

async function setup(options: { tables?: boolean } = {}) {
  const { tables = true } = options;
  const { admin, pools } = await adminWith(tables ? ["reviews"] : [], {
    who: () => ({ id: "u1", name: "Ada" }),
  });
  const path = "/evaluations";
  return {
    pool: pools.reviews,
    admin,
    preview: (...ids: string[]) => admin.get<ReviewPreview>(`${path}/preview?of=${ids.join(",")}`),
    save: (evaluations: string[], name = "") => admin.ask(`${path}/reports`, { evaluations, name }),
    list: (query = "") => admin.get<Listed<SavedReport<ReviewReport>>>(`${path}/reports${query}`),
    report: (id: string) => admin.get<SavedReport<ReviewReport>>(`${path}/reports/${id}`),
    latest: () => admin.get<LatestReviews>(`${path}/latest`),
  };
}
const idOf = (body: unknown) => (body as { id: string }).id;
const rankingOf = ({ content }: { content: unknown }) => {
  const it = content as ReviewReport;
  if (it.kind !== "ranking") throw new Error(it.kind);
  return it.ranking;
};

describe.skipIf(!hasTestDatabase)("a report that was saved", () => {
  it("stays as it was, whatever happens to its evaluations", async () => {
    const { pool, admin, preview, save, list, report } = await setup();
    const one = await evaluationWith(pool, reviews(), { created: -90 });
    const other = await evaluationWith(pool, reviews({ model: "test:large", found: 0 }));
    expect((await preview(other.id, one.id)).saved).toEqual([]);
    const { status, body } = await save([other.id, one.id], " Before the release ");
    expect(status).toBe(201);
    const id = idOf(body);
    const before = await report(id);
    expect(before).toMatchObject({
      id,
      name: "Before the release",
      createdBy: "Ada",
      evaluations: [other.id, one.id],
      gone: [],
      content: {
        kind: "comparison",
        comparison: { base: { id: one.id }, next: { id: other.id }, about: "model" },
        // The days by which people call the instructions stay with it.
        versions: [{ version: "j1" }, { version: "r1" }],
      },
    });
    // Whoever is about to save the same again learns of it, in whatever order they chose them.
    expect((await preview(one.id, other.id)).saved).toMatchObject([{ id }]);
    expect((await preview(one.id)).saved).toEqual([]);

    await admin.ask(`/evaluations/${one.id}/delete`, {});
    const after = await report(id);
    expect(after).toEqual({ ...before, gone: [one.id] });
    expect(await list()).toEqual({ total: 1, rows: [after] });
  });

  it("can be neither changed nor deleted, not even in the database", async () => {
    const { pool, save, admin, list } = await setup();
    const { id } = await evaluationWith(pool, reviews());
    const saved = idOf((await save([id])).body);
    expect((await admin.ask(`/evaluations/reports/${saved}/delete`, {})).status).toBe(404);
    for (const sql of ["DELETE FROM reports", "UPDATE reports SET name='x'", "TRUNCATE reports"])
      await expect(pool.query(sql)).rejects.toThrow("neither changed nor deleted");
    expect((await list()).total).toBe(1);
  });

  it("is only made of what is over and there", async () => {
    const { pool, save, report } = await setup();
    await settingsRow(pool);
    const running = await evaluationWith(pool, [...reviews(), { status: "queued" }]);
    const empty = await evaluationWith(pool, [{ status: "failed", reason: "provider" }]);
    expect(await save([running.id])).toMatchObject({
      status: 409,
      body: { message: expect.stringContaining("still running") as string },
    });
    expect(await save([empty.id])).toMatchObject({
      status: 409,
      body: { message: expect.stringContaining("no results") as string },
    });
    expect((await save([])).status).toBe(400);
    expect((await save([crypto.randomUUID()])).status).toBe(404);
    await expect(report(crypto.randomUUID())).rejects.toThrow("no such report");
  });

  it("comes in a list with pages, the newest first", async () => {
    const { pool, save, list } = await setup();
    const { id } = await evaluationWith(pool, reviews());
    const ids: string[] = [];
    for (let count = 0; count < 11; count++) ids.push(idOf((await save([id])).body));
    const { total, rows } = await list();
    expect([total, rows.length, rows[0]!.id]).toEqual([11, 10, ids.at(-1)]);
    expect((await list("?skip=10")).rows.map((row) => row.id)).toEqual([ids[0]]);
  });

  it("waits for its table where auto review is of an older version", async () => {
    const { pool, preview, save, list, report } = await setup();
    const { id } = await evaluationWith(pool, reviews());
    await pool.query("DROP TABLE reports");
    expect(await list()).toEqual({ total: 0, rows: [] });
    expect(await preview(id)).toMatchObject({ saved: [], content: { kind: "report" } });
    await expect(report(id)).rejects.toThrow("no such report");
    expect(await save([id])).toMatchObject({
      status: 409,
      body: { message: expect.stringContaining("updated first") as string },
    });
  });

  it("has its table made on one machine, where nobody else would", async () => {
    const prepare = vi.fn(() => Promise.resolve());
    const { admin, pools } = await adminWith(["reviews"], {
      worker: {
        look: () => ({ running: false, atOnce: 1, said: null }),
        prepare,
        wake: () => undefined,
        tell: () => Promise.resolve(),
      },
    });
    const { id } = await evaluationWith(pools.reviews, reviews());
    const save = () => admin.ask("/evaluations/reports", { evaluations: [id], name: "" });
    expect((await save()).status).toBe(201);
    expect(prepare).not.toHaveBeenCalled();
    await pools.reviews.query("DROP TABLE reports");
    await save();
    expect(prepare).toHaveBeenCalledOnce();
  });
});

describe.skipIf(!hasTestDatabase)("more than two evaluations", () => {
  it("are put in order by what all of them have reviewed", async () => {
    const { pool, preview, save, report } = await setup();
    const worst = await evaluationWith(pool, reviews({ model: "test:bad", found: 0 }), {
      created: -120,
    });
    // It missed those of the first two pull requests. The last one was another one then.
    const good = await evaluationWith(
      pool,
      reviews({ model: "test:good" }, (index) =>
        index < 2 ? { found: 0 } : index === 7 ? { version: "older" } : {},
      ),
      { created: -90 },
    );
    const best = await evaluationWith(pool, reviews({ model: "test:best" }));
    const answer = await preview(worst.id, good.id, best.id);
    const ranking = rankingOf(answer);
    expect(ranking).toMatchObject({ differs: ["model"], unknown: null, cases: 7 });
    expect(ranking.ranked).toMatchObject([
      { evaluation: { id: best.id }, result: { reviews: 7, score: { value: 100 } }, behind: null },
      { evaluation: { id: good.id }, result: { reviews: 7 } },
      { evaluation: { id: worst.id }, behind: { by: 100, tied: false } },
    ]);
    const bugs = WITH_BUGS.slice(0, 7).flatMap((test) => test.bugs);
    const first = WITH_BUGS.slice(0, 2).flatMap((test) => test.bugs);
    expect(ranking.found).toEqual({ all: 0, none: 0 });
    expect(ranking.some).toHaveLength(bugs.length);
    const missed = ranking.some.filter(({ found }) => !found[1]);
    expect(missed).toHaveLength(first.length);
    expect(missed[0]).toMatchObject({
      found: [true, false, false],
      title: expect.any(String) as string,
    });
    expect(answer.evaluations.map(({ shared }) => shared)).toEqual([7, 7, 7]);

    const saved = await report(idOf((await save([best.id, good.id, worst.id])).body));
    expect(rankingOf(saved)).toEqual(ranking);
  });

  it("say why nobody can put them in order", async () => {
    const { pool, preview } = await setup();
    const one = await evaluationWith(pool, reviews(), { created: -120 });
    const two = await evaluationWith(pool, reviews({ reviewer_version: "r2" }), { created: -90 });
    const other = await evaluationWith(pool, reviews(), { judge: "another", created: -60 });
    const few = await evaluationWith(pool, reviews().slice(0, 3), { created: -30 });
    const graded = rankingOf(await preview(one.id, two.id, other.id));
    expect(graded).toMatchObject({ unknown: "judge", differs: ["instructions"] });
    // They keep the order of the list, the newest first.
    expect(graded.ranked.map(({ evaluation, behind }) => [evaluation.id, behind])).toEqual([
      [other.id, null],
      [two.id, null],
      [one.id, null],
    ]);
    expect(rankingOf(await preview(one.id, two.id, few.id))).toMatchObject({
      unknown: "few",
      cases: 3,
    });
    // Each two of them share some, but there is none that all three have.
    const parts = await Promise.all(
      [0, 1, 2].map((part) =>
        evaluationWith(
          pool,
          reviews().filter((_, index) => index % 3 !== part),
          { created: -20 },
        ),
      ),
    );
    expect(rankingOf(await preview(...parts.map(({ id }) => id)))).toMatchObject({
      unknown: "few",
      cases: 0,
      ranked: [{ result: null }, { result: null }, { result: null }],
    });
  });
});

describe.skipIf(!hasTestDatabase)("the instructions that are in use", () => {
  const uses = (pool: pg.Pool, version: string | null) =>
    insert(pool, "settings", [
      {
        one: true,
        model: "small",
        effort: "low",
        evaluations: 1,
        reviewer_version: version,
        seen_at: new Date(),
      },
    ]);

  it("are not known before auto review has said so", async () => {
    const { latest } = await setup({ tables: false });
    expect(await latest()).toMatchObject({ state: "unknown", inUse: null });
    const { pool, latest: started } = await setup();
    await uses(pool, null);
    expect(await started()).toMatchObject({ state: "unknown", evaluation: null });
  });

  it("have to be evaluated after each change, and reported on", async () => {
    const { pool, latest, save } = await setup();
    await uses(pool, "r2");
    await insert(
      pool,
      "instructions",
      ["r1", "r2"].map((version) => ({
        version,
        kind: "reviewer",
        parts: [{ kind: "prompt", name: "Task", text: version }],
      })),
    );
    expect(await latest()).toMatchObject({ state: "changed", before: null, changes: null });
    await evaluationWith(pool, reviews({ reviewer_version: "r1" }), { created: -200 });
    expect(await latest()).toMatchObject({
      state: "changed",
      inUse: { model: "small", effort: "low", instructions: "r2" },
      before: "r1",
      changes: [{ name: "Task", change: "changed" }],
      covered: { count: 0 },
      evaluation: null,
    });

    const open = [reviews({ reviewer_version: "r2" })[0]!, { status: "queued" as const }];
    const begun = await evaluationWith(pool, open, { created: -100 });
    expect(await latest()).toMatchObject({ state: "running", evaluation: { id: begun.id } });
    await pool.query(
      "UPDATE evaluations SET stopped_at=now(),stopped_because='person' WHERE id=$1",
      [begun.id],
    );
    expect(await latest()).toMatchObject({ state: "stopped", before: "r1" });

    const large = await evaluationWith(pool, reviews({ reviewer_version: "r2", model: "large" }));
    expect(await latest()).toMatchObject({
      state: "evaluated",
      evaluation: { id: large.id },
      sameModel: false,
      covered: { count: 8 },
      report: null,
      before: null,
    });
    // Rather the one with the model that reviews real requests, even if it is older.
    const small = await evaluationWith(pool, reviews({ reviewer_version: "r2" }), { created: -90 });
    expect(await latest()).toMatchObject({ evaluation: { id: small.id }, sameModel: true });
    const { body } = await save([large.id]);
    expect(await latest()).toMatchObject({ state: "reported", report: { id: idOf(body) } });
  });
});

describe.skipIf(!hasTestDatabase)("reports on the chats", () => {
  const path = "/chat-evaluations";
  const long = (right: number, more: Partial<chats.TrialRow> = {}, of = 8) =>
    Array.from({ length: of }, (_, index): chats.TrialRow => ({
      test: chats.LONG[index]!,
      messages: 4,
      seconds: 40,
      grades: [{ verdict: index < right ? "met" : "missed" }],
      ...more,
    }));

  it("stay, and put more than two evaluations in order", async () => {
    const { admin, pool } = await chats.evaluatorWith();
    const add = (rows: chats.TrialRow[], hours: number, model: string) =>
      chats.evaluationWith(pool, rows, { ...chats.hour(hours), model });
    const low = await add([...long(1), { test: "thanks", ...chats.missed }], 3, "test:low");
    const top = await add([...long(8), { test: "thanks" }], 2, "test:top");
    const mid = await add([...long(4), { test: "thanks" }, { test: "read-file" }], 1, "test:mid");
    const ids = [low.id, top.id, mid.id];
    const preview = await admin.get<ChatPreview>(`${path}/preview?of=${ids.join(",")}`);
    expect(preview.content).toMatchObject({
      kind: "ranking",
      ranking: {
        differs: ["model"],
        unknown: null,
        shared: { short: 1, long: 8 },
        same: { right: 1, wrong: 0 },
        ranked: [
          { evaluation: { id: top.id }, score: { right: { value: 100 } }, behind: null },
          { evaluation: { id: mid.id }, short: { count: 1, of: 1 }, behind: { by: 50 } },
          { evaluation: { id: low.id }, short: { count: 0, of: 1 }, behind: { tied: false } },
        ],
      },
    });
    const { some } = (preview.content as { ranking: unknown } as { ranking: ComparedMoreChats })
      .ranking;
    expect(some).toHaveLength(8);
    expect(some.find(({ id }) => id === "thanks")).toMatchObject({
      long: false,
      title: expect.any(String) as string,
      tries: [{ count: 1 }, { count: 1 }, { count: 0 }],
    });

    const saved = await admin.ask(`${path}/reports`, { evaluations: ids, name: "Models" });
    expect(saved.status).toBe(201);
    await admin.ask(`${path}/${low.id}/delete`, {});
    const report = await admin.get<SavedReport<ChatContent>>(`${path}/reports/${idOf(saved.body)}`);
    expect(report).toMatchObject({ name: "Models", createdBy: "Ada", gone: [low.id] });
    expect(report.content).toEqual(preview.content);
    expect(await admin.get(`${path}/reports`)).toMatchObject({
      total: 1,
      rows: [{ gone: [low.id] }],
    });
  });

  it("keep the order of the list where nothing can be said", async () => {
    const { admin, pool } = await chats.evaluatorWith();
    const ids: string[] = [];
    for (const [index, right] of [1, 2, 3].entries())
      ids.unshift((await chats.evaluationWith(pool, long(right, {}, 3), chats.hour(3 - index))).id);
    const { content } = await admin.get<ChatPreview>(`${path}/preview?of=${ids.join(",")}`);
    expect(content).toMatchObject({
      ranking: { unknown: "few", ranked: ids.map((id) => ({ evaluation: { id }, behind: null })) },
    });
  });

  it("have their table made with the first one", async () => {
    const { admin, pool, worker } = await chats.evaluatorWith();
    const { id } = await chats.evaluationWith(pool, [{ test: "thanks" }]);
    await pool.query("DROP TABLE reports");
    expect(await admin.get(`${path}/reports`)).toEqual({ total: 0, rows: [] });
    await admin.ask(`${path}/reports`, { evaluations: [id], name: "" });
    expect(worker.prepare).toHaveBeenCalledOnce();
  });

  it("are due again once the code of the chats has changed", async () => {
    const commits = [{ id: "bbb", subject: "feat: more", at: new Date() }];
    const code = {
      now: vi.fn(() => Promise.resolve({ code: "c2", revision: "bbb", changed: ["a.ts"] })),
      in: vi.fn((revision: string) => Promise.resolve(revision === "aaa" ? "c1" : null)),
      since: vi.fn(() => Promise.resolve(commits)),
    };
    const { admin, pool, state } = await chats.evaluatorWith({ code });
    const latest = () => admin.get<LatestChats>(`${path}/latest`);
    expect(await latest()).toMatchObject({ state: "changed", before: null, commits: null });
    // An older one that only knows its commit, and that something was changed on top of it.
    const old = await chats.evaluationWith(pool, [{ test: "thanks" }], {
      ...chats.hour(3),
      revision: "aaa+changes",
    });
    expect(await latest()).toMatchObject({
      state: "changed",
      revision: "bbb",
      uncommitted: ["a.ts"],
      before: { id: old.id },
      commits: [{ id: "bbb", subject: "feat: more" }],
      covered: { short: { count: 0 }, long: { count: 0 } },
    });
    expect(code.since).toHaveBeenLastCalledWith("aaa");

    const now = { ...chats.hour(2), revision: "bbb", code: "c2" };
    const queued: chats.TrialRow = { test: "read-file", status: "queued", result: null };
    const next = await chats.evaluationWith(pool, [{ test: "thanks" }, queued], now);
    state.running = true;
    expect(await latest()).toMatchObject({ state: "running", evaluation: { id: next.id } });
    state.running = false;
    expect(await latest()).toMatchObject({ state: "stopped" });
    await pool.query("UPDATE trials SET status='done',result='passed' WHERE status='queued'");
    expect(await latest()).toMatchObject({
      state: "evaluated",
      covered: { short: { count: 2 } },
      before: null,
    });
    await admin.ask(`${path}/reports`, { evaluations: [next.id], name: "" });
    expect(await latest()).toMatchObject({ state: "reported", report: { evaluations: [next.id] } });

    // Back at that commit, the older one says enough.
    code.now.mockResolvedValue({ code: "c1", revision: "aaa", changed: [] });
    expect(await latest()).toMatchObject({ state: "evaluated", evaluation: { id: old.id } });
  });

  it("cannot be asked for without git", async () => {
    const { admin } = await chats.evaluatorWith({ tables: false });
    expect(await admin.get(`${path}/latest`)).toMatchObject({ state: "unknown", revision: null });
  });
});
