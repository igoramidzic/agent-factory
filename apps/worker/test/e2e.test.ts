/**
 * The whole service in one process: the public API, a worker and the real
 * pipeline over PostgreSQL. Only the three outside systems are doubles (a scripted
 * model, a local-directory sandbox, an SCM backed by a local git repository), so
 * this covers everything a client can observe.
 */

import type { AddressInfo } from "node:net";
import { buildApp } from "@af/api";
import { createTokenAuth, generateToken, hashToken } from "@af/api/auth";
import { createAccountClient, createClient, followTask, type AgentFactoryClient } from "@af/client";
import { runTask, type EventDto, type FactoryConfig, type PipelineConfig } from "@af/core";
import {
  FakeScm,
  readFromFixture,
  LocalSandboxProvider,
  ScriptedModel,
  createGitFixture,
  type AgentKind,
  type GitFixture,
  type ScriptedTurn,
} from "@af/core/testing";
import { PgJiraDemo, syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decisionScript, file, prompt } from "./decision-model";
import { Worker } from "../src/worker";

const catalog: FactoryConfig = {
  version: 1,
  defaults: { scmProvider: "gitlab" },
  users: [
    { email: "dev@example.com", name: "Dev", admin: false, scm: { gitlab: "dev-login" } },
    { email: "other@example.com", name: "Other", admin: false, scm: {} },
  ],
  tlas: [
    {
      key: "PAY",
      name: "Payments",
      description: "",
      submission: "members",
      members: ["dev@example.com"],
      repos: [
        {
          name: "greeter",
          slug: "acme/greeter",
          description: "Greeting service",
          aliases: [],
          readOnly: false,
        },
      ],
    },
    {
      key: "OPS",
      name: "Operations",
      description: "",
      submission: "members",
      members: ["dev@example.com"],
      repos: [
        {
          name: "runbooks",
          slug: "acme/runbooks",
          description: "On-call docs",
          aliases: [],
          readOnly: false,
        },
      ],
    },
  ],
};

const pipeline: PipelineConfig = {
  authorModel: "author-model",
  reviewerModel: "reviewer-model",
  effort: "low",
  maxReviewRounds: 3,
  maxCheckFixAttempts: 2,
  authorMaxTurns: 10,
  reviewerMaxTurns: 10,
  verifyTimeoutMs: 30_000,
  baseline: "eager",
  parallelChecks: true,
  branchPrefix: "agent-factory/",
  sandboxImage: "unused",
};

const write = (path: string, content: string) => ({ tool: "write_file", input: { path, content } });
const submitWork = (
  title: string,
  responses: { finding_id: string; action: "fixed" | "disputed"; note: string }[] = [],
) => ({
  tool: "submit_work",
  input: { title, summary: `Summary of ${title}`, testing: "ran checks", responses },
});
const review = (
  verdict: "approve" | "request_changes",
  findings: { severity: string; title: string }[] = [],
  prior: { id: string; status: "resolved" | "conceded" | "still_open"; note: string }[] = [],
) => ({
  tool: "submit_review",
  input: {
    verdict,
    summary: verdict === "approve" ? "Looks right." : "Not yet.",
    findings: findings.map((finding) => ({
      ...finding,
      detail: "Evidence here.",
      file: "greet.txt",
      line: 1,
      suggestion: null,
    })),
    prior_findings: prior,
  },
});

describe.skipIf(!hasTestDatabase)("service end to end", () => {
  let db: TestDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let worker: Worker;
  let fixture: GitFixture;
  let scm: FakeScm;
  let sandboxes: LocalSandboxProvider;
  let baseUrl: string;
  let token: string;
  let otherToken: string;
  let script: (agent: AgentKind, run: number) => ScriptedTurn[] = () => [];

  async function tokenFor(email: string): Promise<string> {
    const user = await db.store.findUserByEmail(email);
    const value = generateToken();
    await db.store.createApiToken({ userId: user!.id, name: "e2e", tokenHash: hashToken(value) });
    return value;
  }

  /** A fresh client each time: nothing a session holds matters to the server. */
  const connect = (as = token): AgentFactoryClient => createClient({ baseUrl, token: as });

  beforeAll(async () => {
    db = await createTestDatabase();
    await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
    fixture = await createGitFixture({
      "greet.txt": "hello\n",
      ".agent-factory.yml": 'verify:\n  - "! grep -q broken greet.txt"\n',
    });
    scm = new FakeScm({ "acme/greeter": fixture });
    sandboxes = new LocalSandboxProvider();

    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      jiraDemo: new PgJiraDemo(db.pool),
      jiraPersonalGitLab: async (id) =>
        id === (await db.store.findUserByEmail("dev@example.com"))?.id,
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    token = await tokenFor("dev@example.com");
    otherToken = await tokenFor("other@example.com");

    const deps = {
      personalGitLab: true,
      store: db.store,
      scm,
      sandboxes,
      config: pipeline,
      models: new ScriptedModel((agent, run) => script(agent, run)),
    };
    worker = new Worker({
      store: db.store,
      run: (taskId, signal) => runTask(deps, taskId, { signal }),
      workerId: "e2e-worker",
      concurrency: 1,
      leaseMs: 30_000,
      maxAttempts: 3,
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });
    await worker.start();
  });

  afterAll(async () => {
    await worker.stop();
    await app.close();
    await Promise.all(sandboxes.created.map((sandbox) => sandbox.destroy()));
    await fixture.cleanup();
    await db.cleanup();
  });

  // Pre-upgrade tasks can still be queued without a selection.
  async function legacyTask(client: AgentFactoryClient, prompt: string) {
    return db.store.createTask({
      requesterId: (await client.me()).user.id,
      prompt,
      title: prompt,
      options: {},
    });
  }

  it("confirms a legacy task’s repo, survives a disconnect, and ends in a reviewed pull request", async () => {
    script = (agent) => {
      return agent === "author"
        ? [
            [{ text: "Editing the greeting." }, write("greet.txt", "hi there\n")],
            [submitWork("Friendlier greeting")],
          ]
        : [[review("approve")]];
    };

    // Session one: submit, watch until the task needs an answer, then vanish.
    const first = connect();
    const submitted = await legacyTask(first, "make the greeting friendlier");
    const before: EventDto[] = [];
    const waiting = await followTask(first, submitted.id, {
      onEvent: (event) => before.push(event),
    });
    expect(waiting.status).toBe("awaiting_input");
    expect(waiting.pendingInput).toMatchObject({ kind: "repo_confirmation" });
    const choice = waiting.pendingInput!.options.find(
      (option) => option.label === "PAY/greeter",
    )!.id;
    expect(scm.pullRequests).toHaveLength(0);

    // Session two knows nothing but the token: it finds the task and its question.
    const second = connect();
    const mine = await second.listTasks({ status: "awaiting_input" });
    expect(mine.tasks.map((task) => task.id)).toEqual([submitted.id]);
    expect((await second.getTask(submitted.id)).pendingInput!.question).toContain("PAY/greeter");

    // Nobody else can see it, answer it or stop it.
    const stranger = connect(otherToken);
    expect((await stranger.listTasks()).tasks).toEqual([]);
    await expect(stranger.reply(submitted.id, { choice })).rejects.toMatchObject({
      status: 404,
    });

    await second.reply(submitted.id, { choice });
    const lastSeen = before.at(-1)!.seq;
    const after: EventDto[] = [];
    const done = await followTask(second, submitted.id, {
      after: lastSeen,
      onEvent: (event) => after.push(event),
    });

    expect(done).toMatchObject({
      status: "completed",
      phase: "done",
      tla: "PAY",
      repo: "greeter",
      repoSlug: "acme/greeter",
      title: "Friendlier greeting",
      reviewRounds: 1,
      pendingInput: null,
    });
    expect(done.result).toMatchObject({
      kind: "pull_request",
      draft: false,
      reviewerRequested: "dev-login",
    });

    // The resumed stream starts exactly where the first one stopped.
    expect(after.every((event) => event.seq > lastSeen)).toBe(true);
    const types = [...before, ...after].map((event) => event.type);
    for (const expected of [
      "task.created",
      "input.requested",
      "input.answered",
      "repo.resolved",
      "agent.message",
      "agent.tool",
      "verify.result",
      "review.round",
      "pr.opened",
      "task.completed",
    ]) {
      expect(types).toContain(expected);
    }
    const round = after.find((event) => event.type === "review.round")!;
    expect(round.payload).toMatchObject({ round: 1, verdict: "approve", outcome: "agreed" });

    const pr = scm.pullRequests.at(-1)!.input;
    expect(pr.title).toBe("chore: friendlier greeting");
    expect(pr.body).toContain("agreed after 1 round");
    expect(scm.reviewRequests.at(-1)!.logins).toEqual(["dev-login"]);
    // History stays readable after the fact, from any session.
    const history = await connect().listEvents(submitted.id);
    expect(history.events.length).toBe(before.length + after.length);
  });

  it("escalates a deadlocked review to the requester and records their decision in the PR", async () => {
    const opened = scm.pullRequests.length;
    script = (agent, run) => {
      // Runs are counted across the whole suite; this scenario's own first run of
      // each agent is the one whose conversation starts without prior findings.
      const firstRun = run === 2;
      if (agent === "author") {
        return firstRun
          ? [[write("greet.txt", "hi\n")], [submitWork("Say hi")]]
          : [
              [
                submitWork("Say hi", [
                  {
                    finding_id: "R1-F1",
                    action: "disputed",
                    note: "The task asked for exactly 'hi'.",
                  },
                ]),
              ],
            ];
      }
      return firstRun
        ? [[review("request_changes", [{ severity: "major", title: "Should say hello instead" }])]]
        : [
            [
              review(
                "request_changes",
                [],
                [{ id: "R1-F1", status: "still_open", note: "Hello is better." }],
              ),
            ],
          ];
    };

    const client = connect();
    const submitted = await client.createTask({ repo: "PAY/greeter", prompt: "say hi" });
    const waiting = await followTask(client, submitted.id, { onEvent: () => undefined });
    expect(waiting.status).toBe("awaiting_input");
    expect(waiting.pendingInput).toMatchObject({ kind: "escalation" });
    expect(waiting.pendingInput!.question).toContain("The task asked for exactly 'hi'.");
    expect(waiting.reviewRounds).toBe(2);
    expect(scm.pullRequests).toHaveLength(opened);

    await expect(
      client.reply(submitted.id, { decisions: [{ findingId: "nope", decision: "accept" }] }),
    ).rejects.toMatchObject({ status: 422 });
    await client.reply(submitted.id, {
      decisions: [{ findingId: "R1-F1", decision: "accept", note: "hi is what I want" }],
    });
    const done = await followTask(connect(), submitted.id, { onEvent: () => undefined });

    expect(done.status).toBe("completed");
    expect(done.result).toMatchObject({ kind: "pull_request" });
    const body = scm.pullRequests.at(-1)!.input.body;
    expect(body).toContain("Escalated to the requester");
    expect(body).toContain("hi is what I want");
  });

  it("stops a running shell tool through the API before the first heartbeat", async () => {
    const client = connect();
    const index = sandboxes.created.length;
    script = () => [
      [{ tool: "bash", input: { command: "touch started && sleep 30", timeout_seconds: null } }],
    ];
    const task = await client.createTask({ repo: "PAY/greeter", prompt: "Run a long command" });
    await expect
      .poll(() => sandboxes.created[index]?.readFile("started").catch(() => undefined), {
        timeout: 5000,
      })
      .toBeDefined();
    await expect(connect(otherToken).cancel(task.id)).rejects.toMatchObject({ status: 404 });
    expect((await client.cancel(task.id)).cancelling).toBe(true);
    await expect
      .poll(() => client.getTask(task.id), { timeout: 3000 })
      .toMatchObject({ status: "cancelled", error: null });
    await expect.poll(() => sandboxes.created[index]?.destroyed).toBe(true);
    const events = (await client.listEvents(task.id)).events;
    expect(events.filter((event) => event.type === "task.cancelled")).toHaveLength(1);
    expect(events.some((event) => event.type === "task.failed")).toBe(false);
    script = (agent) =>
      agent === "author"
        ? [[write("greet.txt", "hey")], [submitWork("Greet")]]
        : [[review("approve")]];
    await client.sendMessage(task.id, { text: "Try again" });
    expect((await followTask(client, task.id, { onEvent: () => undefined })).status).toBe(
      "completed",
    );
  });

  it("cancels a task that is waiting for an answer", async () => {
    script = () => [];
    const client = connect();
    const submitted = await legacyTask(client, "do something somewhere");
    const waiting = await followTask(client, submitted.id, { onEvent: () => undefined });
    expect(waiting.status).toBe("awaiting_input");

    const cancelled = await client.cancel(submitted.id);
    expect(cancelled).toMatchObject({ status: "cancelled", pendingInput: null });
    const types = (await client.listEvents(submitted.id)).events.map((event) => event.type);
    expect(types.at(-1)).toBe("task.cancelled");
  });

  it("continues a finished task from another session, on the same pull request", async () => {
    script = (agent) =>
      agent === "author"
        ? [[write("farewell.txt", "bye\n")], [submitWork("Add a farewell")]]
        : [[review("approve")]];
    const first = connect();
    const submitted = await first.createTask({
      repo: "PAY/greeter",
      prompt: "add a farewell file",
    });
    let seen = 0;
    const opened = await followTask(first, submitted.id, {
      onEvent: (event) => (seen = event.seq),
    });
    expect(opened.result).toMatchObject({ kind: "pull_request" });
    const pullRequests = scm.pullRequests.length;
    const published = scm.published.length;
    const branch = scm.published.at(-1)!.input.branch;
    const firstCommit = scm.published.at(-1)!.commitSha;

    // A different session, later: it knows the task only by its id.
    script = (agent) =>
      agent === "author"
        ? [[write("farewell.txt", "goodbye\n")], [submitWork("Say goodbye instead")]]
        : [[review("approve")]];
    const second = connect();
    await expect(
      connect(otherToken).sendMessage(submitted.id, { text: "not mine" }),
    ).rejects.toMatchObject({ status: 404 });
    const queued = await second.sendMessage(submitted.id, { text: "Make it say goodbye" });
    expect(queued.status).toBe("queued");
    const events: EventDto[] = [];
    const done = await followTask(second, submitted.id, {
      after: seen,
      onEvent: (event) => events.push(event),
    });

    expect(submitted.title).toBe("Add a farewell file");
    expect(done).toMatchObject({ status: "completed", turns: 2, title: submitted.title });
    expect(done.result).toMatchObject({ kind: "pull_request", branch });
    // Same pull request, one more commit on its branch.
    expect(scm.pullRequests).toHaveLength(pullRequests);
    expect(scm.published).toHaveLength(published + 1);
    expect(scm.published.at(-1)!.input).toMatchObject({ branch, parents: [firstCommit] });
    const thread = scm.threadLog.at(-1)!;
    expect(thread.notes[0]!.body).toContain("> Make it say goodbye");
    expect(thread.notes[1]!.body).toContain("Summary of Say goodbye instead");

    const types = events.map((event) => event.type);
    expect(types).toContain("user.message");
    expect(types).toContain("pr.updated");
    expect(types).not.toContain("pr.opened");
    expect(events.findLast((event) => event.type === "task.completed")!.payload).toMatchObject({
      turn: 2,
      summary: "Summary of Say goodbye instead",
    });
  });

  it.each(["fix", "accept"] as const)(
    "publishes the demo after a %s decision",
    async (decision) => {
      const runs = { author: 0, reviewer: 0, other: 0 };
      script = (agent) =>
        decisionScript(agent, ++runs[agent], decision === "fix" ? ["R1-F1"] : ["R1-F2"]);
      const client = connect();
      const { id } = await client.createTask({ repo: "PAY/greeter", prompt });
      const watch = () => followTask(client, id, { onEvent: () => undefined });
      const waiting = await watch();
      expect(waiting.pendingInput).toMatchObject({ kind: "escalation" });
      expect(waiting.pendingInput?.details).toMatchObject({
        disagreements: [
          {
            findingId: "R1-F1",
            decisionPrompt: {
              question: "Should a $50 order ship free?",
              fix: "Yes, free shipping starts at $50.00.",
              accept: "No, free shipping starts at $50.01.",
            },
          },
          {
            findingId: "R1-F2",
            decisionPrompt: {
              accept: "Yes, use the $55 subtotal before the coupon.",
              fix: "No, use the $45 total after the coupon.",
            },
          },
        ],
      });
      await client.reply(id, {
        decisions: [
          { findingId: "R1-F1", decision },
          { findingId: "R1-F2", decision: decision === "fix" ? "accept" : "fix" },
        ],
      });
      const done = await watch();
      expect(done.status).toBe("completed");
      expect(done.result?.kind).toBe("pull_request");
      expect(await readFromFixture(fixture, scm.pullRequests.at(-1)!.input.head, file)).toContain(
        decision === "fix" ? ">= 5000" : "> 5000",
      );
    },
  );

  it("publishes once when an MCP client retries a completed submission", async () => {
    script = (agent) =>
      agent === "author"
        ? [[write("greet.txt", "welcome\n")], [submitWork("Welcome visitors")]]
        : [[review("approve")]];
    const before = scm.pullRequests.length;
    const credential = await createAccountClient({ baseUrl, token }).createMcpToken("agent");
    const args = {
      repo: "PAY/greeter",
      prompt: "Welcome visitors",
      request_id: crypto.randomUUID(),
    };
    const submit = async (id: number) => {
      const result = await app.inject({
        method: "POST",
        url: "/v1/mcp",
        headers: {
          authorization: `Bearer ${credential.token}`,
          accept: "application/json, text/event-stream",
        },
        payload: {
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: "submit_task", arguments: args },
        },
      });
      expect(result.statusCode).toBe(200);
      return result.json<{
        result: { structuredContent: { task: { id: string; status: string } } };
      }>().result.structuredContent.task;
    };
    const { id } = await submit(1);
    const done = await followTask(connect(), id, { onEvent: () => undefined });
    expect(done).toMatchObject({
      status: "completed",
      mine: true,
      result: { kind: "pull_request", reviewerRequested: "dev-login" },
    });
    expect(await submit(2)).toMatchObject({ id, status: "completed" });
    expect(scm.pullRequests).toHaveLength(before + 1);
    expect(await readFromFixture(fixture, scm.pullRequests.at(-1)!.input.head, "greet.txt")).toBe(
      "welcome",
    );
  });

  it("takes a Jira mention through review and links the result only for the requester", async () => {
    script = (agent) =>
      agent === "author"
        ? [[write("greet.txt", "good morning\n")], [submitWork("Greet early visitors")]]
        : [[review("approve")]];
    const dev = connect();
    const assignee = (await dev.me()).user.id;
    const { id } = await dev.changeJira({
      action: "create",
      fields: {
        summary: "Morning greeting",
        description: "Use a morning greeting. See MR !985.",
        status: "Ready",
        assignee,
        kind: "Task",
        priority: "Medium",
        label: "",
      },
    });
    const command = {
      action: "comment",
      id,
      revision: 1,
      nonce: crypto.randomUUID(),
      body: "@Codi-Integration implement this in greeter",
    } as const;
    await dev.changeJira(command);
    const linked = async (client: AgentFactoryClient) =>
      (await client.jiraBoard()).comments.find((c) => c.issueId === id && c.bot)?.task;
    const task = await linked(dev);
    expect(task).toBeTruthy();
    const done = await followTask(dev, task!.id, { onEvent: () => undefined });
    expect(done.status).toBe("completed");
    if (done.result?.kind !== "pull_request") throw new Error("Expected a new MR");
    expect(done.result.branch).toContain("CODI-" + id);
    expect(await linked(dev)).toEqual({ id: task!.id, status: "completed", mr: done.result.url });
    expect(await linked(connect(otherToken))).toBeNull();
    expect(await readFromFixture(fixture, done.result.branch, "greet.txt")).toBe("good morning");
  });

  it("waits for the scope before editing and resumes in the same turn", async () => {
    const dev = connect();
    const submission = submitWork("Port to Rust");
    const question = "Which component should move to Rust first?";
    script = () => [
      [
        {
          ...submission,
          input: {
            ...submission.input,
            questions: [{ question, options: [], assumed: "", file: null, line: null }],
          },
        },
      ],
    ];
    const task = await dev.createTask({ repo: "PAY/greeter", prompt: "Port to Rust" });
    const waiting = await followTask(dev, task.id, { onEvent: () => undefined });
    expect(waiting).toMatchObject({
      status: "awaiting_input",
      result: null,
      phase: "implement",
      pendingInput: { kind: "clarification", question },
    });
    script = (agent) =>
      agent === "author"
        ? [[write("cli.rs", "fn main() {}\n")], [submitWork("Port CLI")]]
        : [[review("approve")]];
    await connect().reply(task.id, { text: "Only port the CLI." });
    const done = await followTask(dev, task.id, { onEvent: () => undefined });
    expect(done).toMatchObject({ status: "completed", turns: 1, result: { kind: "pull_request" } });
    const history = (await dev.listEvents(task.id)).events;
    expect(history.filter((e) => e.type === "task.completed")).toHaveLength(1);
    expect(history.find((e) => e.type === "input.answered")?.payload).toMatchObject({
      answer: { text: "Only port the CLI." },
    });
  });
});
