import { randomUUID } from "node:crypto";
import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { Failures } from "../src/chat-failures";
import type { Adoption, Usage } from "../src/chat-usage";
import { failureKind, type ActiveChat, type EndedTurn } from "../src/chats";
import type { Overview } from "../src/overview";
import { adminOn, databaseWith, insert, type Admin } from "../src/testing";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** One moment for all rows, so that the time between two of them is exact. */
const NOW = Date.now();
const at = (ms: number) => new Date(NOW + ms).toISOString();
const OPUS = "anthropic:claude-opus-5-6";
/** In every text that people or the agent wrote. No answer of the app may have it. */
const PRIVATE = "PRIVATE";

const person = (name: string) => ({
  id: randomUUID(),
  email: name.toLowerCase() + "@example.test",
  display_name: name,
});
const [ada, ben, cleo] = [person("Ada"), person("Ben"), person("Cleo")];
const tla = { id: randomUUID(), key: "ACM", name: "Acme" };
const repo = {
  id: randomUUID(),
  tla_id: tla.id,
  name: "shop",
  slug: "acme/PRIVATE-shop",
  scm_provider: "gitlab",
};

const chat = (of: { id: string }, started: number, more: object = {}) => ({
  id: randomUUID(),
  requester_id: of.id,
  prompt: PRIVATE,
  title: PRIVATE,
  status: "completed",
  options: { workflow: "conversation", model: OPUS },
  state: { note: PRIVATE },
  result: { text: PRIVATE },
  error: null,
  attempts: 0,
  locked_by: null,
  lease_expires_at: null,
  created_at: at(started),
  updated_at: at(-MINUTE),
  queued_at: null,
  execution_id: null,
  publication_id: null,
  parent_task_id: null,
  agent_name: null,
  agent_ordinal: null,
  ...more,
});
const works = (lease: number, more: object = {}) => ({
  status: "running",
  locked_by: "conversation:1",
  lease_expires_at: at(lease),
  ...more,
});
const answered = chat(ada, -2 * 60 * MINUTE);
const failed = chat(ben, -3 * DAY, {
  status: "failed",
  options: { workflow: "conversation" },
});
const long = chat(ada, -40 * DAY);
const active = chat(ada, -30 * MINUTE, works(MINUTE));
const waiting = chat(ben, -20 * MINUTE, { status: "queued", queued_at: at(-5 * MINUTE) });
const execution = randomUUID();
const commanded = chat(cleo, -10 * MINUTE, works(MINUTE));
const lost = chat(ben, -50 * MINUTE, works(-MINUTE, { attempts: 1 }));
const helper = chat(ada, -8 * MINUTE, {
  ...works(MINUTE),
  parent_task_id: active.id,
  agent_name: PRIVATE,
  agent_ordinal: 1,
});
// A task of the old kind, which is not a chat.
const old = chat(cleo, -9 * MINUTE, { status: "queued", options: { workflow: "change" } });
const chats = [answered, failed, long, active, waiting, commanded, lost, helper, old];

const event = (of: { id: string }, type: string, ms: number, payload: object = {}) => ({
  task_id: of.id,
  type,
  created_at: at(ms),
  payload: { text: PRIVATE, ...payload },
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
  event(answered, "agent.tool", -110 * MINUTE, { tool: "jira_read", phase: "started" }),
  event(answered, "agent.tool", -109 * MINUTE, { tool: "spawn_agent", phase: "started" }),
  event(long, "agent.tool", -61 * MINUTE, { tool: "jira_propose" }),
  // Of a chat that nobody has had an answer from in this time.
  event(active, "agent.tool", -20 * MINUTE, { tool: "read_skill", phase: "started" }),
];
const command = (failure: string | null, more: object = {}) => ({
  id: randomUUID(),
  task_id: answered.id,
  turn: 1,
  tool_call_id: randomUUID(),
  requester_id: ada.id,
  repo_id: repo.id,
  slug: repo.slug,
  revision: {},
  checkpoint: {},
  operation: { command: PRIVATE },
  phase: "completed",
  created_at: at(-110 * MINUTE),
  claimed_at: at(-110 * MINUTE + 400),
  completed_at: at(-109 * MINUTE),
  result: { stdout: PRIVATE, exitCode: 1, ...(failure && { failure }) },
  ...more,
});
const push = (phase: string, more: object = {}, of = answered) => ({
  id: randomUUID(),
  task_id: of.id,
  policy: {},
  previous_status: "completed",
  receipt: { phase, message: PRIVATE, branch: PRIVATE, updatedAt: at(-90 * MINUTE), ...more },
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
      command(null),
      command("timeout"),
      command("timeout"),
      command("cancelled"),
      command(null, {
        id: execution,
        task_id: commanded.id,
        requester_id: cleo.id,
        phase: "running",
        claimed_at: at(-2 * MINUTE),
        completed_at: null,
        result: null,
      }),
    ]);
    await pool.query("UPDATE tasks SET execution_id=$1 WHERE id=$2", [execution, commanded.id]);
    await insert(pool, "private_publications", [
      push("published", { link: { url: "https://code.test/PRIVATE/1", number: 1 } }),
      // This chat was started on a request that was there.
      push("published", { link: { url: "https://code.test/2", number: 2 }, adopted: true }, failed),
      push("blocked"),
      push("missing"),
    ]);
    const edited = (of: { id: string }, more: object = {}) => ({
      id: randomUUID(),
      task_id: of.id,
      requester_id: ada.id,
      repo_id: repo.id,
      slug: repo.slug,
      base: {},
      turn: 1,
      action: "edit",
      digest: PRIVATE,
      files: [{ path: PRIVATE }],
      created_at: at(-MINUTE),
      completed_at: at(-MINUTE),
      ...more,
    });
    const drafts = [edited(answered), edited(long, { files: [] })];
    // The table counts its rows itself.
    for (const { id, files, ...draft } of drafts)
      await pool.query(
        `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,turn,action,digest,files,
           completed_at) VALUES ($1,$2,$3,$4,$5,'{}',1,'edit',$6,$7,now())`,
        [
          id,
          draft.task_id,
          draft.requester_id,
          draft.repo_id,
          draft.slug,
          draft.digest,
          JSON.stringify(files),
        ],
      );
    await insert(pool, "documents", [
      {
        id: randomUUID(),
        task_id: failed.id,
        name: PRIVATE,
        title: PRIVATE,
        version: 1,
        created_at: at(-MINUTE),
        updated_at: at(-MINUTE),
      },
    ]);
    await insert(pool, "side_chat_turns", [
      {
        task_id: answered.id,
        chat_id: randomUUID(),
        id: randomUUID(),
        position: 1,
        question: PRIVATE,
        kind: "answer",
        text: PRIVATE,
        tokens: 700,
        sent: false,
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
      "/chats/active",
      "/chats/turns",
      "/chats/turns?outcome=failed",
      "/overview",
      "/chats/failures?last=31&unit=week",
      "/chats/usage?last=31&unit=week",
      "/chats/adoption?last=31&unit=week",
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
      chat: answered.id,
      model: OPUS,
      milliseconds: 60_000,
      tokens: { input: 1000, cached: 600, output: 50 },
    });
    // The service noted no time for this one: it is that from the message to the end.
    expect(rows[3]).toMatchObject({ model: null, milliseconds: 20_000, tokens: null });
    expect((await turns("?outcome=stopped")).rows.length).toBe(1);
    expect((await turns(`?person=${ben.id}`)).rows.map(({ person }) => person)).toEqual(["Ben"]);
    const rest = await turns("?before=" + rows[2]!.seq);
    expect(rest.rows.map(({ seq }) => seq)).toEqual(rows.slice(3).map(({ seq }) => seq));
  });

  it("say what went wrong, and how long people waited", async () => {
    const week = await admin.get<Failures>("/chats/failures?last=7&unit=day");
    expect(week.totals).toMatchObject({
      answered: 1,
      failed: 2,
      stopped: 1,
      people: 2,
      total: { half: 60_000 },
      first: { half: 2000 },
      queue: { half: 100 },
    });
    expect(week.before).toMatchObject({ answered: 0, failed: 0, total: { half: null } });
    expect(week.pushes).toEqual({ published: 1, blocked: 1, uncertain: 1 });
    expect(week.reasons.map(({ kind, count, people }) => [kind, count, people]).sort()).toEqual([
      ["model_request_failed", 1, 1],
      ["other", 1, 1],
    ]);
    // Each day has its own, so that one can see when it began.
    expect(week.periods.length).toBe(7);
    const broken = week.reasons.find(({ kind }) => kind === "model_request_failed")!;
    expect(broken.periods.indexOf(1)).toBe(week.periods.findIndex(({ failed }) => failed === 1));
    expect(week.models.map(({ model, answered, failed }) => [model, answered, failed])).toEqual([
      [OPUS, 1, 1],
      [null, 0, 1],
    ]);
    // A command that ended with an error of its own did run, and one that was stopped was meant to.
    expect(week.commands).toMatchObject({
      count: 4,
      failures: [{ failure: "timeout", count: 2 }],
      wait: { half: 400 },
    });
    // What the time before had is told apart.
    const days = await admin.get<Failures>("/chats/failures?last=2&unit=day");
    expect([days.totals.failed, days.before.failed]).toEqual([1, 1]);
  });

  it("are counted by day, person and model, and against the time before", async () => {
    const usage = await admin.get<Usage>("/chats/usage?last=30&unit=day&zone=UTC");
    expect(usage.totals).toEqual({
      // Ada's old chat was used in this time, and did not begin in it.
      people: 2,
      newPeople: 1,
      chats: 3,
      newChats: 2,
      turns: 4,
      failed: 2,
      input: 1000,
      cached: 600,
      output: 50,
      ratings: { bad: 1, fine: 0, good: 2 },
    });
    expect(usage.before).toMatchObject({ people: 1, newPeople: 1, chats: 1, turns: 1, input: 9 });
    expect(usage.everybody).toBe(3);
    expect(usage.people.map(({ person, turns, chats }) => [person, turns, chats])).toEqual([
      ["Ada", 3, 2],
      ["Ben", 1, 1],
    ]);
    expect(usage.models.map(({ model, turns }) => [model, turns])).toEqual([
      [OPUS, 3],
      [null, 1],
    ]);
    // Every day is there, with or without a turn.
    expect(usage.periods.length).toBe(30);
    const sum = (of: (period: (typeof usage.periods)[number]) => number) =>
      usage.periods.reduce((sum, period) => sum + of(period), 0);
    expect(sum(({ turns }) => turns)).toBe(4);
    expect(sum(({ stopped }) => stopped)).toBe(1);
    expect(sum(({ newPeople }) => newPeople)).toBe(1);
    expect(sum(({ ratings }) => ratings.good)).toBe(2);
    expect(usage.side).toEqual({ answers: 1, tokens: 700 });
    // Those of a good answer are praise.
    expect(usage.reasons).toEqual([{ reason: "quality", count: 1 }]);
  });

  it("are counted by the hour of the viewer", async () => {
    const hours = async (zone: string) => {
      const { hours } = await admin.get<Usage>(`/chats/usage?last=30&unit=day&zone=${zone}`);
      expect(hours.reduce((sum, { turns }) => sum + turns, 0)).toBe(4);
      return hours.map(({ weekday, hour }) => `${weekday} ${hour}`).sort();
    };
    const moments = [-3 * DAY + 20_000, -119 * MINUTE, -99 * MINUTE, -60 * MINUTE];
    const inUtc = moments.map((ms) => {
      const date = new Date(NOW + ms);
      return `${date.getUTCDay() || 7} ${date.getUTCHours()}`;
    });
    expect(await hours("UTC")).toEqual([...new Set(inUtc)].sort());
    expect(await hours("Asia/Tokyo")).not.toEqual(await hours("UTC"));
  });

  it("say how far they come, what is used in them and who comes back", async () => {
    const { steps, features, cohorts } = await admin.get<Adoption>(
      "/chats/adoption?last=30&unit=day",
    );
    // A request that was there before is not one that a chat opened, and an empty draft no change.
    expect(steps).toEqual([
      { step: "used", chats: 3, people: 2 },
      { step: "command", chats: 1, people: 1 },
      { step: "changed", chats: 1, people: 1 },
      { step: "requested", chats: 1, people: 1 },
    ]);
    expect(features.length).toBe(11);
    expect(features.filter(({ chats }) => chats)).toEqual([
      { feature: "jira", chats: 2, people: 1 },
      { feature: "documents", chats: 1, people: 1 },
      { feature: "agents", chats: 1, people: 1 },
      { feature: "side", chats: 1, people: 1 },
    ]);
    expect(cohorts.length).toBe(8);
    expect(cohorts.map(({ active }) => active.length)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
    // Ada, 40 days ago, who is back in the last of the weeks.
    const first = cohorts.find(({ people }) => people)!;
    expect(first).toMatchObject({ people: 1 });
    expect(first.active[0]).toBe(1);
    expect(first.active.reduce((sum, people) => sum + people, 0)).toBeGreaterThan(1);
  });

  it("are summed up in the overview, beside what cannot be read", async () => {
    const { chats: summary, index, reviews } = await admin.get<Overview>("/overview");
    expect(summary).toMatchObject({
      problem: null,
      data: {
        working: 3,
        waiting: 1,
        lost: 1,
        waitingSince: expect.any(String) as string,
        day: { ended: 2, failed: 1, people: 1 },
        usual: { ended: 1, failed: 1 },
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
      totals: { answered: 0, total: { half: null, most: null } },
      reasons: [],
    });
    expect(await admin.get("/chats/adoption")).toMatchObject({
      steps: [{ step: "used", chats: 0 }, {}, {}, {}],
    });
    expect(await admin.get("/chats/usage")).toMatchObject({
      people: [],
      models: [],
      totals: { people: 0, turns: 0 },
      everybody: 0,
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
