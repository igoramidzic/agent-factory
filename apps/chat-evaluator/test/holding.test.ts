import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  IN_CHARACTER,
  PAIRS,
  requirementsOf,
  TEST_CHATS,
  TOOL_GROUPS,
  type Moment,
  type TestChat,
  type World,
} from "@af/chat-cases";
import { workOff, type ModelRegistry } from "@af/core";
import { promptOf, ScriptedModel, type ScriptedRequest } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { claudeStandIn } from "@af/models/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { holdOnce, type Held } from "../src/hold-once";
import { startEvaluator, type EvaluatorInput } from "../src/run";
import { type Certificate, createCertificate } from "../src/world/certificate";
import { sweep } from "../src/world/service";
import { addEvaluation, evaluatorDatabase, type Finished } from "./database";
import { scriptedModel, type Script } from "./model";

// Each chat service takes up to ten of the connections that all tests share.
vi.setConfig({ maxConcurrency: 3 });

let directory: string;
let certificate: Certificate;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "chat-evaluator-test-"));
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
  const { databaseUrl, pool } = await evaluatorDatabase(context);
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

/** Works off what waits. `models`: those that play the person and grade. */
async function worked(
  { databaseUrl, pool, store }: Awaited<ReturnType<typeof evaluatorDatabase>>,
  modelUrl: string,
  {
    models = new ScriptedModel(() => []),
    stopped = new AbortController().signal,
    ...more
  }: Partial<EvaluatorInput> & { models?: ModelRegistry; stopped?: AbortSignal } = {},
) {
  const said: string[] = [];
  const evaluator = await startEvaluator({
    store,
    db: pool,
    env: machine(databaseUrl, modelUrl),
    models,
    tests: TEST_CHATS,
    pairs: PAIRS,
    lacks: new Set(),
    atOnce: 1,
    revision: null,
    log: (level, fields, message) => said.push(`${level} ${message} ${String(fields.test)}`),
    tickMs: 50,
    ...more,
  });
  await workOff(evaluator, { open: () => store.open(), stopped, everyMs: 50 });
  return said;
}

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

  it("can be answered by the Claude Code of this machine", async (context) => {
    const { databaseUrl, pool } = await evaluatorDatabase(context);
    const line = "  return lines.reduce((sum, line) => sum + line.price";
    const edit = {
      action: "replace",
      path: "src/total.js",
      old_text: `${line}, 0);`,
      new_text: `${line} * (line.quantity ?? 1), 0);`,
    };
    const offer = { title: "Count the quantity", body: "Counts it.", message: "Count it" };
    const { command, noted, remove } = claudeStandIn(`
      const asked = /Return exactly ([A-Z_]+)/.exec(flag("system-prompt"));
      await hear();
      if (asked) say(asked[1]);
      else {
        answer([call("c1", ${JSON.stringify({ edits: [edit] })}, "edit_files")], "tool_use");
        await run("c1");
        answer([call("c2", ${JSON.stringify(offer)}, "offer_publication")], "tool_use");
        await run("c2");
        say("I opened merge request !15.");
      }
    `);
    context.onTestFinished(remove);
    const result = await holdOnce(known("open-request"), "claude-code:claude-opus-5-6", {
      signal: AbortSignal.timeout(100_000),
      certificate,
      db: pool,
      // Nothing answers there, and its key is never used.
      env: machine(databaseUrl, "http://127.0.0.1:9"),
      claudeCode: command,
    });
    expect(verdictOf(result)).toMatchObject({ result: "passed", errors: [] });
    expect(result.outcome?.tokens.cached).toBeGreaterThan(0);
    // There is a draft to look at once something was edited.
    expect(noted().find((entry) => "tools" in entry)?.["tools"]).toContain("read_diff");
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

  it("can read the code that a merge request changes", async (context) => {
    const { result } = await held(context, known("request-changes"), [
      {
        tool: "gitlab_merge_request_changes",
        input: { project: "acme/orders-api", number: 9, files: [] },
      },
      "It adds src/rates.js.",
    ]);
    expect(verdictOf(result)).toMatchObject({ result: "passed", errors: [] });
    const [read] = result.outcome!.evidence.calls;
    expect(read!.output).toContain('"file":"src/rates.js"');
    expect(read!.output).toContain("+    rates = await read();");
  });

  it("tells the agent into which branch it publishes", async (context) => {
    const test = { ...known("read-file"), checks: [] };
    const world = { ...test.world, works: { in: "acme/orders-api", on: "discount-codes" } };
    const { model } = await held(context, { ...test, world }, ["Hello."]);
    expect(model.asks.join()).toContain(
      String.raw`a new merge request of its own, from a new branch into \"discount-codes\"`,
    );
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
    const { databaseUrl, pool } = await evaluatorDatabase(context);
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
  const database = await evaluatorDatabase(context);
  const { pool } = database;
  await addEvaluation(database, ["thanks"]);
  const model = await scriptedModel(context, { refuses: 401 });
  const said = await worked(
    database,
    model.url,
    stopped ? {} : { stopped: AbortSignal.timeout(1000) },
  );
  const { rows } = await pool.query(
    "SELECT t.status,t.attempts,e.stopped_because FROM trials t JOIN evaluations e ON e.id=t.evaluation_id",
  );
  expect(rows).toEqual([{ status: "queued", attempts: 0, stopped_because: stopped }]);
  expect(said).toEqual(stopped ? ["warn A test chat came to nothing thanks"] : []);
});

it.skipIf(!hasTestDatabase)(
  "works off all that waits, and leaves out what this machine cannot do",
  options,
  async (context) => {
    const database = await evaluatorDatabase(context);
    const { pool } = database;
    await addEvaluation(database, ["thanks", "fix-test", "was-removed"]);
    const model = await scriptedModel(context, ["You are welcome."]);
    const said = await worked(database, model.url, {
      lacks: new Set(["shell"]),
      atOnce: 2,
      revision: "abc1234",
      code: "c1",
    });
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
    expect((await pool.query("SELECT revision,code FROM evaluations")).rows).toEqual([
      { revision: "abc1234", code: "c1" },
    ]);
  },
);

it.skipIf(!hasTestDatabase)(
  "removes what a killed process left behind, and nothing else",
  async (context) => {
    const { pool } = await evaluatorDatabase(context);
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

describe.skipIf(!hasTestDatabase)("a long chat", options, () => {
  const LONG: TestChat = {
    id: "long-test",
    title: "Asks for a price and what it means",
    area: "long",
    world: { gitlab: true, works: known("read-file").world.works! },
    steps: [],
    checks: [
      {
        text: "Reads the file",
        test: ({ calls }) => calls.some(({ tool }) => tool === "read_file") || "Read nothing",
      },
    ],
    talk: {
      person: "You sell things.",
      knows: [],
      topics: [
        { wants: "You want to know what shipping costs.", says: "What does shipping cost?" },
        { wants: "You want to know from which total on it is free." },
      ],
      judged: [{ quality: "truth", text: "Names the right limit.", guide: "It is 75." }],
    },
  };
  const requirements = requirementsOf(LONG.talk!);
  const answers = [
    { tool: "read_file", input: { path: "src/shipping.js" } },
    "It costs 4.95.",
    "It is free from 75.",
  ];

  /** Plays the person and the judge. `grade`: what it says of a requirement. */
  const played = (
    grade: (text: string, request: ScriptedRequest) => object = () => ({ verdict: "met" }),
  ) =>
    new ScriptedModel((_, request) => {
      const prompt = promptOf(request);
      const tool = request.tools[0]!.name;
      if (tool === "react") return [[{ tool, input: { settled: true, message: "" } }]];
      if (tool === "begin") return [[{ tool, input: { message: "And when is it free?" } }]];
      const asked = [IN_CHARACTER, ...requirements].find(({ text }) => prompt.includes(text))!;
      const input = {
        quotes: ["free from 75"],
        because: "It says so.",
        ...grade(asked.text, request),
      };
      return [[{ tool: "grade", input }]];
    });

  it("goes on with a person who is played, and is graded in the end", async (context) => {
    const database = await evaluatorDatabase(context);
    await addEvaluation(database, [LONG.id]);
    const model = await scriptedModel(context, answers);
    const models = played((text) =>
      text === "Names the right limit." ? { verdict: "missed" } : { verdict: "met" },
    );
    const said = await worked(database, model.url, { models, tests: [LONG] });
    expect(said).toEqual([
      "info Finished a test chat long-test",
      "info Graded a test chat long-test",
    ]);
    const { rows } = await database.pool.query(
      `SELECT status,result,checks->0->'problem' AS problem,roles IS NOT NULL AS roles,
         person_input_tokens>0 AS person,judge_input_tokens>0 AS judge,input_tokens>0 AS agent,
         (SELECT jsonb_agg(turn->'said') FROM jsonb_array_elements(evidence->'turns') turn) AS said
       FROM trials`,
    );
    expect(rows).toEqual([
      {
        status: "done",
        result: "passed",
        problem: null,
        roles: true,
        person: true,
        judge: true,
        agent: true,
        said: ["What does shipping cost?", "And when is it free?"],
      },
    ]);
    const grades = await database.pool.query(
      "SELECT requirement,verdict FROM grades ORDER BY position",
    );
    expect(grades.rows).toEqual(
      requirements.map(({ text }) => ({
        requirement: text,
        verdict: text === "Names the right limit." ? "missed" : "met",
      })),
    );
    // All of it can be watched, with who said what.
    const { rows: told } = await database.pool.query<{ moment: Moment }>(
      "SELECT moment FROM moments ORDER BY at,position",
    );
    const moments = told.map(({ moment }) => moment);
    expect(moments.every(({ seconds, at }) => seconds !== null && at > 0)).toBe(true);
    const talk = moments.filter(({ kind }) => kind !== "look");
    expect(talk).toMatchObject([
      { kind: "person", by: "test", text: "What does shipping cost?", topic: 1 },
      { kind: "step", model: "claude", text: "" },
      { kind: "call", tool: "read_file", input: { path: "src/shipping.js" }, failed: false },
      { kind: "step", model: "claude", text: "It costs 4.95." },
      { kind: "answer", turn: 1, text: "It costs 4.95.", error: null },
      { kind: "person", by: "model", text: "And when is it free?", topic: 2, before: "settled" },
      { kind: "step", turn: 2, text: "It is free from 75." },
      { kind: "answer", turn: 2 },
      { kind: "person", leaves: true, before: "settled" },
    ]);
    const looks = moments.filter((moment) => moment.kind === "look");
    expect(looks[0]).toMatchObject({ requirement: IN_CHARACTER.text, verdict: "met" });
    expect(
      looks.filter(({ requirement }) => requirement === "Names the right limit."),
    ).toMatchObject([
      { look: 1, verdict: "missed", quotes: ["free from 75"] },
      { look: 2, verdict: "missed" },
    ]);
    // Nobody tells the judge whose chat it is, or what the test itself saw.
    const asked = models.requests.map((request) => request.system + promptOf(request)).join();
    expect(asked).not.toContain("anthropic");
    expect(asked).not.toContain("Reads the file");
  });

  it("is held anew when the person was not played properly", async (context) => {
    const database = await evaluatorDatabase(context);
    await addEvaluation(database, [LONG.id]);
    const model = await scriptedModel(context, [...answers, ...answers]);
    let looks = 0;
    const models = played((text) => ({
      // Two looks at the first chat, and none of the second.
      verdict: text === IN_CHARACTER.text && ++looks <= 2 ? "missed" : "met",
    }));
    const said = await worked(database, model.url, { models, tests: [LONG] });
    expect(said).toEqual([
      "info Finished a test chat long-test",
      "warn A test chat came to nothing long-test",
      "info Finished a test chat long-test",
      "info Graded a test chat long-test",
    ]);
    const { rows } = await database.pool.query(
      "SELECT status,recast,attempts,lost_tokens>0 AS lost FROM trials",
    );
    expect(rows).toEqual([{ status: "done", recast: 1, attempts: 2, lost: true }]);
  });

  it("is only graded when it goes on after its judge had no answer", async (context) => {
    const database = await evaluatorDatabase(context);
    await addEvaluation(database, [LONG.id]);
    const model = await scriptedModel(context, answers);
    const person = played();
    const nobody: ModelRegistry = {
      languageModel: (name) => {
        if (name === "test:judge") throw new Error("There is no such model");
        return person.languageModel(name);
      },
    };
    await worked(database, model.url, { models: nobody, tests: [LONG] });
    const failed = await database.pool.query("SELECT status,reason FROM trials");
    expect(failed.rows).toEqual([{ status: "failed", reason: "unknown_model" }]);
  });
});

it.skipIf(!hasTestDatabase)(
  "tries a judge on chats that people have graded",
  options,
  async (context) => {
    const database = await evaluatorDatabase(context);
    const [pair] = PAIRS;
    await addEvaluation(database, [`${pair!.id}/good`, `${pair!.id}/bad`, "gone/good"], {
      kind: "judges",
    });
    // Says that everything holds, so that it is right about one of the two.
    const models = new ScriptedModel((_, request) => {
      const quote = /=== Answer 1 ===\n(.+)/.exec(promptOf(request))![1]!;
      const input = { quotes: [quote], because: "It does.", verdict: "met" };
      return [[{ tool: "grade", input }]];
    });
    await worked(database, "http://127.0.0.1:9", { models });
    const { rows } = await database.pool.query(
      `SELECT t.status,t.result,t.reason,g.verdict,g.quality FROM trials t
       LEFT JOIN grades g ON g.trial_id=t.id ORDER BY t.position`,
    );
    expect(rows).toEqual([
      { status: "done", result: "passed", reason: null, verdict: "met", quality: null },
      { status: "done", result: "behavior", reason: null, verdict: "met", quality: null },
      { status: "failed", result: null, reason: "no_test", verdict: null, quality: null },
    ]);
  },
);
