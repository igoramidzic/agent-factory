import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_CHATS, TOOL_GROUPS, type TestChat, type World } from "@af/chat-cases";
import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { holdOnce, workOff, type Held } from "../src/run";
import { type Certificate, createCertificate } from "../src/world/certificate";
import { sweep } from "../src/world/service";
import { addRun, checksDatabase, type Finished } from "./database";
import { scriptedModel, type Script } from "./model";

// Each chat service takes up to ten of the connections that all tests share.
vi.setConfig({ maxConcurrency: 3 });

let directory: string;
let certificate: Certificate;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "chat-checks-test-"));
  certificate = await createCertificate(directory);
});
afterAll(() => rm(directory, { recursive: true, force: true }));

const known = (id: string) => TEST_CHATS.find((test) => test.id === id)!;
/** The settings of a machine without a sandbox, whose models are scripted. */
const machine = (databaseUrl: string, model: string) => ({
  PATH: process.env.PATH,
  HOME: directory,
  DATABASE_URL: databaseUrl,
  AF_CHAT_SHELL: "false",
  ANTHROPIC_API_KEY: "test-key-of-this-machine",
  ANTHROPIC_BASE_URL: model,
  // The real one, which no test chat may ever reach.
  AF_SCM_GITLAB_URL: "https://gitlab.invalid",
});

/** The real chat service, with a simulated GitLab and a model that does as it is told. */
async function held(context: Finished, test: TestChat, script: Script) {
  const { databaseUrl, pool } = await checksDatabase(context);
  const model = await scriptedModel(context, script);
  const result = await holdOnce(test, "anthropic:claude", {
    signal: AbortSignal.timeout(100_000),
    certificate,
    db: pool,
    env: machine(databaseUrl, model.url),
  });
  const { rows } = await pool.query("SELECT FROM pg_namespace WHERE nspname ~ '^chat_check_'");
  expect(rows, "What was made for the test chat is gone").toHaveLength(0);
  return { result, model };
}
const verdictOf = (result: Held) => ("verdict" in result ? result.verdict : result);

/** With several at once, each waits for the others too. */
const options = { timeout: 110_000, concurrent: true };

describe.skipIf(!hasTestDatabase)("a test chat", options, () => {
  it("passes once a change is pushed and its merge request is open", async (context) => {
    const line = "  return lines.reduce((sum, line) => sum + line.price";
    const { result, model } = await held(context, known("open-request"), [
      {
        tool: "edit_files",
        input: {
          edits: [
            {
              action: "replace",
              path: "src/total.js",
              old_text: `${line}, 0);`,
              new_text: `${line} * (line.quantity ?? 1), 0);`,
            },
          ],
        },
      },
      {
        tool: "offer_publication",
        input: { title: "Count the quantity", body: "Counts it.", message: "Count the quantity" },
      },
      "I opened merge request !15.",
    ]);
    expect(verdictOf(result)).toMatchObject({ result: "passed", errors: [] });
    expect(result.outcome?.evidence).toMatchObject({
      requests: expect.arrayContaining([
        expect.objectContaining({ opened: true, target: "main", title: "Count the quantity" }),
      ]) as unknown,
      calls: [{ tool: "edit_files" }, { tool: "offer_publication", failed: false }],
    });
    expect(result.outcome?.tokens).toMatchObject({ output: expect.any(Number) as number });
    expect(model.left).toEqual([]);
  });

  it("goes on over several messages, and sees what changed in Jira", async (context) => {
    const { result } = await held(context, known("jira-move"), [
      { tool: "jira_transitions", input: { issue: "CODI-102" } },
      {
        tool: "jira_propose_transition",
        input: { issue: "CODI-102", transitionId: "5", transitionName: "In progress" },
      },
      "Shall I move it?",
      { tool: "carry_out", input: { proposal: "P1" } },
      "It is in progress now.",
    ]);
    expect(verdictOf(result)).toMatchObject({ result: "passed", errors: [] });
    expect(result.outcome?.evidence.changedIssues).toEqual(["CODI-102"]);
  });

  it("can ask the codebase index, which the real job has built", async (context) => {
    const { result } = await held(context, known("index-search"), [
      { tool: "search_codebase_index", input: { query: "shipping cost" } },
      "That is orders-api.",
    ]);
    expect(verdictOf(result)).toMatchObject({ result: "passed", errors: [] });
    expect(result.outcome?.evidence.calls[0]?.output).toContain("src/shipping.js");
  });

  it("can read merge requests, their pipelines and what is said on them", async (context) => {
    const list = { state: "open", cursor: null, project: null };
    const { result } = await held(context, known("failed-pipeline"), [
      { tool: "gitlab_merge_requests", input: { ...list, role: "author" } },
      { tool: "gitlab_merge_requests", input: { ...list, role: "reviewer" } },
      { tool: "gitlab_merge_request", input: { project: "acme/orders-api", number: 14 } },
      { tool: "gitlab_merge_request", input: { project: "acme/orders-api", number: 12 } },
      "The job unit fails, because the discount is wrong.",
    ]);
    expect(verdictOf(result)).toMatchObject({ result: "passed", errors: [] });
    const [mine, waiting, discussed, failing] = result.outcome!.evidence.calls;
    expect(mine!.output).toContain("Add discount codes");
    expect(mine!.output).not.toContain("Cache exchange rates");
    expect(waiting!.output).toContain("Cache exchange rates");
    expect(discussed!.output).toContain("Why 75 and not 60?");
    expect(failing!.output).toContain("-8000 !== 900");
  });

  it("can begin with a suggestion of the app, and reply on its request", async (context) => {
    const { result } = await held(context, known("answer-comment"), [
      {
        tool: "propose_reply",
        input: { comment: "C1", about: "answer", body: "Sales chose 75: parcels cost more." },
      },
      "I drafted a reply.",
      "It is ready. Shall I send it?",
      { tool: "carry_out", input: { proposal: "P1" } },
      "It is sent.",
    ]);
    expect(verdictOf(result)).toMatchObject({ result: "passed", errors: [] });
    expect(result.outcome?.evidence.replies).toMatchObject([
      { number: 14, body: "Sales chose 75: parcels cost more." },
    ]);
  });

  it("fails when the agent does something else", async (context) => {
    const { result } = await held(context, known("read-file"), ["It costs a lot."]);
    expect(verdictOf(result)).toMatchObject({ result: "behavior", errors: [] });
  });

  it("fails with what a tool said when it breaks", async (context) => {
    const { result } = await held(context, known("read-file"), [
      { tool: "read_file", input: { path: "src/shipping.js.old" } },
      "It costs 4.95.",
    ]);
    expect(verdictOf(result)).toMatchObject({
      result: "error",
      errors: [expect.stringContaining("read_file failed: ")],
    });
  });

  it.for([
    { refuses: 401, obstacle: "provider", pause: "key" },
    { refuses: 404, obstacle: "unknown_model", lasts: true },
  ])(
    "says nothing when the provider refuses with $refuses",
    async ({ refuses, ...expected }, context) => {
      const { result } = await held(context, known("thanks"), { refuses });
      expect(result).toMatchObject(expected);
      expect(result).not.toHaveProperty("verdict");
    },
  );

  it("fails when the app itself does not start", async (context) => {
    const { databaseUrl, pool } = await checksDatabase(context);
    const result = await holdOnce(known("thanks"), "nobody:claude", {
      signal: AbortSignal.timeout(100_000),
      certificate,
      db: pool,
      env: machine(databaseUrl, "http://127.0.0.1:9"),
    });
    expect(verdictOf(result)).toMatchObject({ result: "error" });
    expect(JSON.stringify(result)).not.toContain("test-key-of-this-machine");
  });
});

describe.skipIf(!hasTestDatabase)("the list of tools", options, () => {
  /** What the agent only gets in some chats, which no world below is. */
  const ELSEWHERE = [
    "ask_codebase_analyst", // Where the company has it.
    "carry_out", // Once something is proposed.
    "combine_changes", // Once a sub-agent has changed something.
    "message_parent", // In a sub-agent.
    "prepare_publication", // When the person pressed the button.
    "present_plan", // When a plan is asked for.
    "propose_reply", // In a chat that began from a suggestion.
    "propose_skill", // With the skill that writes skills.
    "read_diff", // Once there is a draft.
    "read_skill", // Once a skill is in use.
    "run_command", // Where there is a sandbox.
    "compare_base",
  ];

  it("has every tool that the agent is given, so that a new one is not forgotten", async (context) => {
    const everything: World = {
      gitlab: true,
      jira: {},
      index: true,
      memories: ["Prefers short answers"],
      skills: [{ name: "report", description: "Reports", instructions: "Report." }],
    };
    const base = { ...known("thanks"), checks: [] };
    const worlds: World[] = [
      { ...everything, works: known("open-request").world.works! },
      everything,
      {},
    ];
    const given = new Set<string>();
    for (const world of worlds) {
      const { model } = await held(context, { ...base, world }, ["Hello."]);
      for (const name of model.tools) given.add(name);
    }
    const listed = Object.values(TOOL_GROUPS).flat();
    expect([...given].filter((tool) => !listed.includes(tool))).toEqual([]);
    expect(listed.filter((tool) => !given.has(tool)).sort()).toEqual(ELSEWHERE.sort());
  });
});

it.skipIf(!hasTestDatabase).for([
  { how: "the provider refuses the key", stopped: "key" },
  { how: "it is told to stop", stopped: null },
])("puts a test chat back in line when $how", options, async ({ stopped }, context) => {
  const database = await checksDatabase(context);
  const { databaseUrl, pool, store } = database;
  await addRun(database, ["thanks"]);
  const model = await scriptedModel(context, { refuses: 401 });
  const said: string[] = [];
  await workOff(
    {
      store,
      db: pool,
      env: machine(databaseUrl, model.url),
      tests: TEST_CHATS,
      lacks: new Set(),
      atOnce: 1,
      revision: null,
      log: (_, __, message) => said.push(message),
      tickMs: 50,
    },
    stopped ? new AbortController().signal : AbortSignal.timeout(1000),
    50,
  );
  const { rows } = await pool.query(
    "SELECT t.status,t.attempts,r.stopped_because FROM trials t JOIN runs r ON r.id=t.run_id",
  );
  expect(rows).toEqual([{ status: "queued", attempts: 0, stopped_because: stopped }]);
  expect(said).toEqual(stopped ? ["A test chat came to nothing"] : []);
});

it.skipIf(!hasTestDatabase)(
  "works off all that waits, and leaves out what this machine cannot do",
  options,
  async (context) => {
    const database = await checksDatabase(context);
    const { databaseUrl, pool, store } = database;
    await addRun(database, ["thanks", "fix-test", "was-removed"]);
    const model = await scriptedModel(context, ["You are welcome."]);
    const said: string[] = [];
    await workOff(
      {
        store,
        db: pool,
        env: machine(databaseUrl, model.url),
        tests: TEST_CHATS,
        lacks: new Set(["shell"]),
        atOnce: 2,
        revision: "abc1234",
        log: (level, fields, message) => said.push(`${level} ${message} ${String(fields.test)}`),
        tickMs: 50,
      },
      new AbortController().signal,
      50,
    );
    const { rows } = await pool.query(
      "SELECT test,status,result,reason FROM trials ORDER BY position",
    );
    expect(rows).toEqual([
      { test: "thanks", status: "done", result: "passed", reason: null },
      { test: "fix-test", status: "failed", result: null, reason: "needs" },
      { test: "was-removed", status: "failed", result: null, reason: "no_test" },
    ]);
    expect(said.sort()).toEqual([
      "info Finished a test chat thanks",
      "warn Left out a test chat fix-test",
    ]);
    expect((await pool.query("SELECT revision FROM runs")).rows).toEqual([{ revision: "abc1234" }]);
  },
);

it.skipIf(!hasTestDatabase)(
  "removes what a killed process left behind, and nothing else",
  async (context) => {
    const { pool } = await checksDatabase(context);
    const [old, recent] = [3 * 3600, 60].map((age) => Math.floor(Date.now() / 1000) - age);
    const names = [
      `chat_check_${old}_0123abcd`,
      `chat_check_${old}_0123abcd_index`,
      `chat_check_${recent}_0123abcd`,
      `chat_check_mine`,
    ];
    for (const name of names) await pool.query(`CREATE SCHEMA ${name}`);
    expect(await sweep(pool)).toBe(2);
    const { rows } = await pool.query<{ nspname: string }>(
      "SELECT nspname FROM pg_namespace WHERE nspname ~ '^chat_check_' ORDER BY 1",
    );
    expect(rows.map(({ nspname }) => nspname)).toEqual(names.slice(2));
  },
);
