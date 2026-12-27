import { randomUUID } from "node:crypto";
import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import {
  daysUntilNow,
  failureKind,
  type ActiveChat,
  type EndedTurn,
  type Failures,
  type Usage,
} from "../src/server/chats";
import type { Overview } from "../src/server/overview";
import { adminOn, databaseWith, insert, type Admin } from "./server";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** One moment for all rows, so that the time between two of them is exact. */
const NOW = Date.now();
const at = (ms: number) => new Date(NOW + ms).toISOString();
const OPUS = "anthropic:claude-opus-5-6";
/** In every text that people or the agent wrote. No answer of the app may have it. */
const PRIVATE = "PRIVATE";

const person = (name: string) => ({
  ...{ id: randomUUID(), email: name.toLowerCase() + "@example.test", display_name: name },
});
const [ada, ben, cleo] = [person("Ada"), person("Ben"), person("Cleo")];
const tla = { id: randomUUID(), key: "ACM", name: "Acme" };
const repo = {
  ...{ id: randomUUID(), tla_id: tla.id, name: "shop", slug: "acme/PRIVATE-shop" },
  scm_provider: "gitlab",
};

const chat = (of: { id: string }, started: number, more: object = {}) => ({
  ...{
    id: randomUUID(),
    requester_id: of.id,
    prompt: PRIVATE,
    title: PRIVATE,
    status: "completed",
  },
  ...{ options: { workflow: "conversation", model: OPUS }, state: { note: PRIVATE } },
  ...{
    result: { text: PRIVATE },
    error: null,
    attempts: 0,
    locked_by: null,
    lease_expires_at: null,
  },
  ...{ created_at: at(started), updated_at: at(-MINUTE), queued_at: null, execution_id: null },
  ...{ publication_id: null, parent_task_id: null, agent_name: null, agent_ordinal: null, ...more },
});
const works = (lease: number, more: object = {}) => ({
  ...{ status: "running", locked_by: "conversation:1", lease_expires_at: at(lease), ...more },
});
const answered = chat(ada, -2 * 60 * MINUTE);
const failed = chat(ben, -3 * DAY, {
  ...{ status: "failed", options: { workflow: "conversation" } },
});
const long = chat(ada, -40 * DAY);
const active = chat(ada, -30 * MINUTE, works(MINUTE));
const waiting = chat(ben, -20 * MINUTE, { status: "queued", queued_at: at(-5 * MINUTE) });
const execution = randomUUID();
const commanded = chat(cleo, -10 * MINUTE, works(MINUTE));
const lost = chat(ben, -50 * MINUTE, works(-MINUTE, { attempts: 1 }));
const helper = chat(ada, -8 * MINUTE, {
  ...works(MINUTE),
  ...{ parent_task_id: active.id, agent_name: PRIVATE, agent_ordinal: 1 },
});
// A task of the old kind, which is not a chat.
const old = chat(cleo, -9 * MINUTE, { status: "queued", options: { workflow: "change" } });
const chats = [answered, failed, long, active, waiting, commanded, lost, helper, old];

const event = (of: { id: string }, type: string, ms: number, payload: object = {}) => ({
  ...{ task_id: of.id, type, created_at: at(ms), payload: { text: PRIVATE, ...payload } },
});
const usageOf = (inputTokens: number, cachedInputTokens: number, outputTokens: number) => ({
  usage: { inputTokens, cachedInputTokens, outputTokens },
});
const events = [
  event(long, "task.created", -40 * DAY),
  event(long, "task.completed", -40 * DAY + MINUTE, usageOf(9, 9, 9)),
  event(failed, "task.created", -3 * DAY),
  event(failed, "task.failed", -3 * DAY + 20_000, {
    error: "The request to the model failed. Please try again.",
  }),
  event(answered, "task.created", -120 * MINUTE),
  event(answered, "task.completed", -119 * MINUTE, {
    ...usageOf(1000, 600, 50),
    timing: { totalMs: 60_000, firstTokenMs: 2000, queueMs: 100 },
    summary: PRIVATE,
  }),
  event(answered, "user.message", -100 * MINUTE),
  event(answered, "task.cancelled", -99 * MINUTE, { reason: PRIVATE }),
  // What is no text of the service stays where it is.
  event(long, "user.message", -61 * MINUTE),
  event(long, "task.failed", -60 * MINUTE, { error: `${PRIVATE} went wrong` }),
  event(active, "task.created", -30 * MINUTE),
  event(commanded, "task.created", -10 * MINUTE),
  event(lost, "task.created", -50 * MINUTE),
  event(helper, "task.created", -8 * MINUTE),
];
const command = (failure: string | null, more: object = {}) => ({
  ...{ id: randomUUID(), task_id: answered.id, turn: 1, tool_call_id: randomUUID() },
  ...{ requester_id: ada.id, repo_id: repo.id, slug: repo.slug, revision: {}, checkpoint: {} },
  ...{ operation: { command: PRIVATE }, phase: "completed", created_at: at(-110 * MINUTE) },
  ...{ claimed_at: at(-110 * MINUTE + 400), completed_at: at(-109 * MINUTE) },
  ...{ result: { stdout: PRIVATE, exitCode: 1, ...(failure && { failure }) }, ...more },
});
const push = (phase: string) => ({
  ...{ id: randomUUID(), task_id: answered.id, policy: {}, previous_status: "completed" },
  receipt: { phase, message: PRIVATE, branch: PRIVATE, updatedAt: at(-90 * MINUTE) },
});

describe.skipIf(!hasTestDatabase)("the chats", () => {
  let admin: Admin;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const database = await databaseWith("chats");
    const { chats: pool } = database.pools;
    await insert(pool, "users", [ada, ben, cleo]);
    await insert(pool, "tlas", [tla]);
    await insert(pool, "repos", [repo]);
    await insert(pool, "tasks", chats);
    await insert(pool, "task_events", events);
    await insert(pool, "conversation_executions", [
      ...[command(null), command("timeout"), command("timeout"), command("cancelled")],
      command(null, {
        ...{ id: execution, task_id: commanded.id, requester_id: cleo.id, phase: "running" },
        ...{ claimed_at: at(-2 * MINUTE), completed_at: null, result: null },
      }),
    ]);
    await pool.query("UPDATE tasks SET execution_id=$1 WHERE id=$2", [execution, commanded.id]);
    await insert(pool, "private_publications", [
      push("published"),
      push("blocked"),
      push("missing"),
    ]);
    await insert(pool, "side_chat_turns", [
      {
        ...{ task_id: answered.id, chat_id: randomUUID(), id: randomUUID(), position: 1 },
        ...{ question: PRIVATE, kind: "answer", text: PRIVATE, tokens: 700, sent: false },
        created_at: at(-MINUTE),
      },
    ]);
    const rated = { reasons: ["quality"], details: PRIVATE, updated_at: at(-MINUTE) };
    await insert(pool, "chat_feedback", [
      { task_id: answered.id, seq: 1, rating: "good", ...rated },
      { task_id: answered.id, seq: 2, rating: "good", ...rated },
      { task_id: failed.id, seq: 0, rating: "bad", ...rated },
    ]);
    admin = adminOn(database.databaseUrl);
    close = async () => {
      await admin.close();
      await database.close();
    };
  });
  afterAll(() => close());

  it("are never quoted, whatever is asked", async () => {
    const addresses = [
      ...["/chats/active", "/chats/turns", "/chats/turns?outcome=failed", "/overview"],
      ...["/chats/failures?days=90", "/chats/usage?days=90"],
    ];
    for (const address of addresses) {
      const answer = JSON.stringify(await admin.get(address));
      expect(answer.length).toBeGreaterThan(100);
      expect(answer).not.toContain(PRIVATE);
    }
  });

  it("are shown while something works on them, the longest first", async () => {
    const rows = await admin.get<ActiveChat[]>("/chats/active");
    expect(
      rows.map(({ person, state, doing, subagent }) => [person, state, doing, subagent]),
    ).toEqual([
      ["Ben", "lost", "answer", false],
      ["Ben", "waiting", "answer", false],
      ["Ada", "working", "answer", false],
      ["Ada", "working", "answer", true],
      ["Cleo", "working", "command", false],
    ]);
    expect(rows[0]!.restarts).toBe(1);
    const minutes = rows.map(({ since }) => Math.round((Date.now() - Date.parse(since!)) / MINUTE));
    expect(minutes).toEqual([50, 5, 30, 8, 2]);
  });

  it("list the turns that ended, page by page", async () => {
    const turns = (query = "") =>
      admin.get<{ rows: EndedTurn[]; next: string | null }>("/chats/turns" + query);
    const { rows, next } = await turns();
    expect(next).toBeNull();
    expect(rows.map(({ person, outcome, failure }) => [person, outcome, failure])).toEqual([
      ["Ada", "failed", "other"],
      ["Ada", "stopped", null],
      ["Ada", "answered", null],
      ["Ben", "failed", "model_request_failed"],
      ["Ada", "answered", null],
    ]);
    expect(rows[2]).toMatchObject({
      ...{ chat: answered.id, model: OPUS, milliseconds: 60_000, firstMilliseconds: 2000 },
      tokens: { input: 1000, cached: 600, output: 50 },
    });
    // The service noted no time for this one: it is that from the message to the end.
    expect(rows[3]).toMatchObject({ model: null, milliseconds: 20_000, tokens: null });
    expect((await turns("?outcome=stopped")).rows.length).toBe(1);
    expect((await turns(`?person=${ben.id}`)).rows.map(({ person }) => person)).toEqual(["Ben"]);
    const rest = await turns("?before=" + rows[2]!.seq);
    expect(rest.rows.map(({ seq }) => seq)).toEqual(rows.slice(3).map(({ seq }) => seq));
  });

  it("say what went wrong lately, and how long people waited", async () => {
    const week = await admin.get<Failures>("/chats/failures?days=7");
    expect(week).toMatchObject({
      ...{ days: 7, answered: 1, failed: 2, stopped: 1 },
      ...{ day: { ended: 2, failed: 1 }, usual: { ended: 1, failed: 1 } },
      speed: { total: { half: 60_000 }, first: { half: 2000 }, queue: { half: 100 } },
      pushes: { published: 1, blocked: 1, uncertain: 1, stopped: 0 },
    });
    expect(week.reasons.map(({ kind, count, people }) => [kind, count, people]).sort()).toEqual([
      ["model_request_failed", 1, 1],
      ["other", 1, 1],
    ]);
    // A command that ended with an error of its own did run, and one that was stopped was meant to.
    expect(week.commands).toMatchObject({
      ...{ count: 4, failures: [{ failure: "timeout", count: 2 }], wait: { half: 400 } },
    });
    expect((await admin.get<Failures>("/chats/failures?days=1")).failed).toBe(1);
  });

  it("are counted by day, person and model", async () => {
    const usage = await admin.get<Usage>("/chats/usage?days=30&zone=UTC");
    expect(usage.totals).toEqual({
      // Ada's old chat was used in this time, and did not begin in it.
      ...{ people: 2, chats: 3, newChats: 2, turns: 4, failed: 2, everybody: 3 },
      ...{ input: 1000, cached: 600, output: 50 },
    });
    expect(usage.people.map(({ person, turns, chats }) => [person, turns, chats])).toEqual([
      ["Ada", 3, 2],
      ["Ben", 1, 1],
    ]);
    expect(usage.models.map(({ model, turns }) => [model, turns])).toEqual([
      [OPUS, 3],
      [null, 1],
    ]);
    // Every day is there, with or without a turn.
    expect(usage.days.length).toBe(31);
    expect(usage.days.reduce((sum, { turns }) => sum + turns, 0)).toBe(4);
    expect(usage.days.reduce((sum, { stopped }) => sum + stopped, 0)).toBe(1);
    expect(usage.side).toEqual({ answers: 1, tokens: 700 });
    expect(usage.ratings).toEqual({ bad: 1, fine: 0, good: 2 });
  });

  it("are summed up in the overview, beside what cannot be read", async () => {
    const { chats: summary, index, reviews } = await admin.get<Overview>("/overview");
    expect(summary).toMatchObject({
      problem: null,
      data: {
        ...{ working: 3, waiting: 1, lost: 1, waitingSince: expect.any(String) as string },
        ...{ day: { ended: 2, failed: 1, people: 1 }, usual: { ended: 1, failed: 1 } },
      },
    });
    expect([index.problem, reviews.problem]).toEqual(["missing", "missing"]);
  });
});

describe.skipIf(!hasTestDatabase)("chats that nobody has started", () => {
  it("have empty pages", async () => {
    const { databaseUrl, close } = await databaseWith("chats");
    const admin = adminOn(databaseUrl);
    onTestFinished(async () => {
      await admin.close();
      await close();
    });
    expect(await admin.get("/chats/active")).toEqual([]);
    expect(await admin.get("/chats/turns")).toEqual({ rows: [], next: null });
    expect(await admin.get("/chats/failures")).toMatchObject({
      ...{ answered: 0, reasons: [], speed: { total: { half: null, most: null } } },
    });
    expect(await admin.get("/chats/usage")).toMatchObject({
      ...{ people: [], models: [], totals: { people: 0, turns: 0, everybody: 0 } },
    });
  });
});

describe("the texts of a failure", () => {
  it("are told apart by the service's own words, and no other leaves the server", () => {
    expect(failureKind("The service stopped 4 times while this chat was working.")).toBe(
      "restarts",
    );
    expect(failureKind("Could not prepare publication. x")).toBe("publication");
    expect(failureKind("Could not finish the review. x")).toBe("review");
    expect(failureKind("Could not finish the answer. Please try again.")).toBe("unfinished");
    expect(failureKind("ENOENT /home/sam/secret")).toBe("other");
    expect(failureKind(null)).toBe("other");
  });
});

describe("the days until now", () => {
  it("are those of the viewer", () => {
    const now = Date.parse("2026-03-30T02:00:00Z");
    // It is still the 29th in New York, and clocks went forward in Berlin the night before.
    expect(daysUntilNow(2, "America/New_York", now)).toEqual([
      ...["2026-03-27", "2026-03-28", "2026-03-29"],
    ]);
    expect(daysUntilNow(2, "Europe/Berlin", now)).toEqual([
      ...["2026-03-28", "2026-03-29", "2026-03-30"],
    ]);
  });
});
