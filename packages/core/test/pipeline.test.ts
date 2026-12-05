import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelRequest } from "../src/ports/model";
import {
  CANCEL_REASON,
  runTask,
  type PipelineConfig,
  type PipelineDeps,
} from "../src/pipeline/orchestrator";
import { parseState } from "../src/pipeline/state";
import {
  FakeScm,
  InMemoryStore,
  LocalSandboxProvider,
  ScriptedModel,
  createGitFixture,
  type AgentKind,
  type GitFixture,
  type ScriptedTurn,
} from "../src/testing";

const config: PipelineConfig = {
  authorModel: "author-model",
  reviewerModel: "reviewer-model",
  resolverModel: "resolver-model",
  effort: "low",
  maxReviewRounds: 3,
  maxCheckFixAttempts: 2,
  authorMaxTurns: 10,
  reviewerMaxTurns: 10,
  verifyTimeoutMs: 30_000,
  baselineVerify: true,
  branchPrefix: "agent-factory/",
  sandboxImage: "unused",
};

const submitWork = (
  title: string,
  responses: { finding_id: string; action: "fixed" | "disputed"; note: string }[] = [],
) => ({
  tool: "submit_work",
  input: { title, summary: `Summary of ${title}`, testing: "ran checks", responses },
});
const approve = (
  prior: { id: string; status: "resolved" | "conceded" | "still_open"; note: string }[] = [],
) => ({
  tool: "submit_review",
  input: { verdict: "approve", summary: "Looks right.", findings: [], prior_findings: prior },
});
const requestChanges = (
  title: string,
  prior: { id: string; status: "resolved" | "conceded" | "still_open"; note: string }[] = [],
  severity = "major",
) => ({
  tool: "submit_review",
  input: {
    verdict: "request_changes",
    summary: "Not yet.",
    findings: [
      { severity, title, detail: "Evidence here.", file: "greet.txt", line: 1, suggestion: null },
    ],
    prior_findings: prior,
  },
});
const write = (path: string, content: string) => ({ tool: "write_file", input: { path, content } });

describe("pipeline", () => {
  let fixture: GitFixture;
  let store: InMemoryStore;
  let scm: FakeScm;
  let sandboxes: LocalSandboxProvider;

  beforeEach(async () => {
    fixture = await createGitFixture({
      "greet.txt": "hello\n",
      // The check passes while greet.txt does not contain the word "broken".
      ".agent-factory.yml": 'verify:\n  - "! grep -q broken greet.txt"\n',
      ".gitignore": "ignored/\n",
    });
    store = new InMemoryStore();
    scm = new FakeScm({ "acme/greeter": fixture });
    sandboxes = new LocalSandboxProvider();
    const pay = store.addTla("PAY", "Payments");
    const ops = store.addTla("OPS", "Operations");
    store.addRepo(pay, "greeter", "acme/greeter", { description: "Greeting service" });
    store.addRepo(ops, "runbooks", "acme/runbooks", { description: "On-call docs" });
  });

  afterEach(async () => {
    await fixture.cleanup();
    await Promise.all(sandboxes.created.map((sandbox) => sandbox.destroy()));
  });

  function deps(
    script: (agent: AgentKind, run: number, request: ModelRequest) => ScriptedTurn[],
  ): PipelineDeps & {
    model: ScriptedModel;
  } {
    return { store, scm, sandboxes, config, model: new ScriptedModel(script) };
  }

  function submit(prompt: string, options = {}) {
    const user = store.addUser("dev@example.test", { fake: "dev-login" });
    return store.addTask(user, prompt, options);
  }

  it("goes from an explicit request to a reviewed pull request", async () => {
    const task = submit("In PAY/greeter, change the greeting to say hi");
    const d = deps((agent) =>
      agent === "author"
        ? [
            [{ text: "Editing." }, write("greet.txt", "hi\n"), write("ignored/junk.txt", "x")],
            [submitWork("Say hi")],
          ]
        : [
            [{ tool: "bash", input: { command: "cat greet.txt", timeout_seconds: null } }],
            [approve()],
          ],
    );

    expect(await runTask(d, task.id)).toBe("completed");

    const done = store.tasks.get(task.id)!;
    expect(done).toMatchObject({ status: "completed", phase: "done", title: "Say hi" });
    expect(done.result).toMatchObject({
      kind: "pull_request",
      number: 1,
      draft: false,
      reviewerRequested: "dev-login",
    });

    // Published through the SCM API from file contents, never by pushing from the sandbox.
    expect(scm.published).toHaveLength(1);
    const { input } = scm.published[0]!;
    expect(input.baseSha).toBe(fixture.head);
    expect(input.branch).toMatch(/^agent-factory\/[0-9a-f]{8}-say-hi$/);
    expect(input.changes).toHaveLength(1);
    expect(input.changes[0]).toMatchObject({ path: "greet.txt", kind: "upsert", mode: "100644" });
    expect(new TextDecoder().decode((input.changes[0] as { content: Uint8Array }).content)).toBe(
      "hi\n",
    );

    const pr = scm.pullRequests[0]!.input;
    expect(pr).toMatchObject({ base: "main", title: "Say hi", draft: false });
    expect(pr.body).toContain("agreed after 1 round");
    expect(pr.body).toContain("| `! grep -q broken greet.txt` | passed |");

    // The reviewer has a different model and never sees the author's conversation.
    const reviewerRequest = d.model.requests.find((r) =>
      r.tools.some((t) => t.name === "submit_review"),
    )!;
    expect(reviewerRequest.model).toBe("reviewer-model");
    expect(reviewerRequest.messages).toHaveLength(1);
    expect(reviewerRequest.tools.map((t) => t.name)).toEqual([
      "bash",
      "read_file",
      "submit_review",
    ]);
    const reviewerPrompt = (reviewerRequest.messages[0]!.content[0] as { text: string }).text;
    expect(reviewerPrompt).toContain("+hi");
    expect(reviewerPrompt).not.toContain("Editing.");

    const types = store.eventsOf(task.id).map((e) => e.type);
    expect(types).toContain("repo.resolved");
    expect(types).toContain("verify.result");
    expect(types).toContain("review.round");
    expect(types).toContain("pr.opened");
    expect(types.at(-1)).toBe("task.completed");
    expect(sandboxes.created.every((sandbox) => sandbox.destroyed)).toBe(true);
  });

  it("asks which repo when the request is not explicit, then continues from the answer", async () => {
    const task = submit("make the greeting friendlier");
    const d = deps((agent) => {
      if (agent === "resolver") {
        return [
          [
            {
              tool: "rank_repositories",
              input: { candidates: [{ tla: "PAY", repo: "greeter", reason: "owns the greeting" }] },
            },
          ],
        ];
      }
      return agent === "author"
        ? [[write("greet.txt", "hi there\n")], [submitWork("Friendlier greeting")]]
        : [[approve()]];
    });

    expect(await runTask(d, task.id)).toBe("awaiting_input");
    const question = store.pendingInput(task.id)!;
    expect(question.kind).toBe("repo_confirmation");
    expect(question.options[0]).toMatchObject({ id: "1", label: "PAY/greeter" });
    expect(store.tasks.get(task.id)!.status).toBe("awaiting_input");
    expect(sandboxes.created).toHaveLength(0);

    store.answer(task.id, { choice: "1" });
    expect(await runTask(d, task.id)).toBe("completed");
    expect(store.tasks.get(task.id)!.result).toMatchObject({ kind: "pull_request" });
  });

  it("re-asks when the confirmation names nothing usable", async () => {
    const task = submit("make the greeting friendlier");
    const d = deps(() => [[{ tool: "rank_repositories", input: { candidates: [] } }]]);
    expect(await runTask(d, task.id)).toBe("awaiting_input");
    store.answer(task.id, { text: "ZZZ/unknown" });
    expect(await runTask(d, task.id)).toBe("awaiting_input");
    expect(store.pendingInput(task.id)!.question).toContain("does not match");
  });

  it("iterates: reviewer finds a problem, author fixes it, reviewer confirms", async () => {
    const task = submit("In PAY/greeter, say hi");
    const d = deps((agent, run) => {
      if (agent === "author") {
        return run === 1
          ? [[write("greet.txt", "hi\n")], [submitWork("Say hi")]]
          : [
              [write("greet.txt", "hi!\n")],
              [
                submitWork("Say hi", [
                  { finding_id: "R1-F1", action: "fixed", note: "Added the exclamation mark." },
                ]),
              ],
            ];
      }
      return run === 1
        ? [[requestChanges("Greeting lacks punctuation")]]
        : [[approve([{ id: "R1-F1", status: "resolved", note: "Fixed." }])]];
    });

    expect(await runTask(d, task.id)).toBe("completed");
    expect(d.model.runsOf("author")).toBe(2);
    expect(d.model.runsOf("reviewer")).toBe(2);

    // The second author pass is a fresh conversation that is told about the finding.
    const secondAuthor = d.model.requests.filter(
      (r) => r.messages.length === 1 && r.tools.some((t) => t.name === "submit_work"),
    )[1]!;
    const prompt = (secondAuthor.messages[0]!.content[0] as { text: string }).text;
    expect(prompt).toContain("R1-F1 [major] Greeting lacks punctuation");
    expect(prompt).toContain("already worked on this task");

    const body = scm.pullRequests[0]!.input.body;
    expect(body).toContain("agreed after 2 round(s)");
    expect(body).toContain("Greeting lacks punctuation");
    expect(body).toContain("Added the exclamation mark.");
    const content = scm.published[0]!.input.changes[0] as { content: Uint8Array };
    expect(new TextDecoder().decode(content.content)).toBe("hi!\n");
  });

  it("escalates a deadlock to the requester and opens the PR on their decision to accept", async () => {
    const task = submit("In PAY/greeter, say hi");
    const d = deps((agent, run) => {
      if (agent === "author") {
        return run === 1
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
      return run === 1
        ? [[requestChanges("Should say hello instead")]]
        : [
            [
              requestChanges(
                "Unrelated nit",
                [{ id: "R1-F1", status: "still_open", note: "I still think hello is better." }],
                "nit",
              ),
            ],
          ];
    });

    expect(await runTask(d, task.id)).toBe("awaiting_input");
    const escalation = store.pendingInput(task.id)!;
    expect(escalation.kind).toBe("escalation");
    expect(escalation.question).toContain("deadlocked");
    expect(escalation.question).toContain("The task asked for exactly 'hi'.");
    expect(scm.pullRequests).toHaveLength(0);
    // Nothing is held while waiting: the sandbox is gone and the work is a checkpoint.
    expect(sandboxes.created.every((sandbox) => sandbox.destroyed)).toBe(true);
    expect(store.checkpoints.get(task.id)!.patch).toContain("+hi");

    store.answer(task.id, {
      decisions: [{ findingId: "R1-F1", decision: "accept", note: "hi is what I want" }],
    });
    expect(await runTask(d, task.id)).toBe("completed");

    // Accepting changes nothing, so no further agent runs were needed.
    expect(d.model.runsOf("author")).toBe(2);
    expect(d.model.runsOf("reviewer")).toBe(2);
    const body = scm.pullRequests[0]!.input.body;
    expect(body).toContain("Escalated to the requester");
    expect(body).toContain("## Requester decisions");
    expect(body).toContain("accept as is (sided with the author) — hi is what I want");
    expect(
      new TextDecoder().decode(
        (scm.published[0]!.input.changes[0] as { content: Uint8Array }).content,
      ),
    ).toBe("hi\n");
  });

  it("carries out a requester's decision to fix, with a confirmation review that cannot block", async () => {
    const task = submit("In PAY/greeter, say hi", { maxReviewRounds: 1 });
    const d = deps((agent, run) => {
      if (agent === "author") {
        return run === 1
          ? [[write("greet.txt", "hi\n")], [submitWork("Say hi")]]
          : [
              [write("greet.txt", "hello there\n")],
              [
                submitWork("Say hello", [
                  { finding_id: "R1-F1", action: "fixed", note: "Now hello." },
                ]),
              ],
            ];
      }
      return run === 1
        ? [[requestChanges("Should say hello instead")]]
        : [
            [
              requestChanges("Still something", [
                { id: "R1-F1", status: "resolved", note: "Done." },
              ]),
            ],
          ];
    });

    expect(await runTask(d, task.id)).toBe("awaiting_input");
    expect(store.pendingInput(task.id)!.question).toContain("limit of 1 round");

    store.answer(task.id, { choice: "fix_all", text: "use hello" });
    expect(await runTask(d, task.id)).toBe("completed");

    const directed = d.model.requests.filter(
      (r) => r.messages.length === 1 && r.tools.some((t) => t.name === "submit_work"),
    )[1]!;
    const prompt = (directed.messages[0]!.content[0] as { text: string }).text;
    expect(prompt).toContain("REQUESTER DECISION (binding): fix this.");
    expect(prompt).toContain("use hello");

    const state = parseState(store.tasks.get(task.id)!.state);
    expect(state.rounds.map((r) => r.advisory)).toEqual([false, true]);
    expect(state.findings.find((f) => f.id === "R1-F1")!.status).toBe("resolved");
    // The confirmation pass raised a new major finding; it is recorded, not blocking.
    const body = scm.pullRequests[0]!.input.body;
    expect(body).toContain("## Open points for the human reviewer");
    expect(body).toContain("Still something");
    expect(
      new TextDecoder().decode(
        (scm.published[0]!.input.changes[0] as { content: Uint8Array }).content,
      ),
    ).toBe("hello there\n");
  });

  it("cancels the task when the requester abandons at escalation", async () => {
    const task = submit("In PAY/greeter, say hi", { maxReviewRounds: 1 });
    const d = deps((agent) =>
      agent === "author"
        ? [[write("greet.txt", "hi\n")], [submitWork("Say hi")]]
        : [[requestChanges("No")]],
    );
    expect(await runTask(d, task.id)).toBe("awaiting_input");
    store.answer(task.id, { choice: "abandon" });
    expect(await runTask(d, task.id)).toBe("cancelled");
    expect(store.tasks.get(task.id)!.status).toBe("cancelled");
    expect(scm.pullRequests).toHaveLength(0);
  });

  it("gives the author a bounded number of passes to fix failing checks before review", async () => {
    const task = submit("In PAY/greeter, say hi");
    const d = deps((agent, run) => {
      if (agent === "author") {
        return run === 1
          ? [[write("greet.txt", "broken\n")], [submitWork("Say hi")]]
          : [[write("greet.txt", "hi\n")], [submitWork("Say hi")]];
      }
      return [[approve()]];
    });
    expect(await runTask(d, task.id)).toBe("completed");
    expect(d.model.runsOf("author")).toBe(2);
    expect(d.model.runsOf("reviewer")).toBe(1);

    const fixPass = d.model.requests.filter(
      (r) => r.messages.length === 1 && r.tools.some((t) => t.name === "submit_work"),
    )[1]!;
    expect((fixPass.messages[0]!.content[0] as { text: string }).text).toContain("some failed");
    const results = store.eventsOf(task.id, "verify.result").map((e) => e.payload.passed);
    expect(results).toEqual([false, true]);
    expect(scm.pullRequests[0]!.input.draft).toBe(false);
  });

  it("opens a draft PR when checks still fail and the requester accepts that", async () => {
    const task = submit("In PAY/greeter, say hi", { maxReviewRounds: 1 });
    const d = deps((agent) =>
      agent === "author"
        ? [[write("greet.txt", "broken\n")], [submitWork("Say hi")]]
        : [[approve()]],
    );
    // Three author passes (one plus two fix attempts), then one review round, then escalation.
    expect(await runTask(d, task.id)).toBe("awaiting_input");
    expect(d.model.runsOf("author")).toBe(3);
    const escalation = store.pendingInput(task.id)!;
    expect(escalation.question).toContain("Check fails");

    store.answer(task.id, { choice: "accept_all" });
    expect(await runTask(d, task.id)).toBe("completed");
    expect(scm.pullRequests[0]!.input.draft).toBe(true);
    expect(scm.pullRequests[0]!.input.body).toContain("**fails**");
  });

  it("does not hold pre-existing failures against the change", async () => {
    await fixture.cleanup();
    fixture = await createGitFixture({
      "greet.txt": "hello\n",
      ".agent-factory.yml": 'verify:\n  - "false"\n',
    });
    scm = new FakeScm({ "acme/greeter": fixture });
    const task = submit("In PAY/greeter, say hi");
    const d = deps((agent) =>
      agent === "author" ? [[write("greet.txt", "hi\n")], [submitWork("Say hi")]] : [[approve()]],
    );
    expect(await runTask(d, task.id)).toBe("completed");
    expect(d.model.runsOf("author")).toBe(1);
    expect(scm.pullRequests[0]!.input.draft).toBe(false);
    expect(scm.pullRequests[0]!.input.body).toContain("also fails on the base branch");
  });

  it("discards whatever the reviewer changes in the workspace", async () => {
    const task = submit("In PAY/greeter, say hi");
    const d = deps((agent) =>
      agent === "author"
        ? [[write("greet.txt", "hi\n")], [submitWork("Say hi")]]
        : [
            [
              {
                tool: "bash",
                input: {
                  command: "echo tampered > greet.txt; echo x > extra.txt",
                  timeout_seconds: null,
                },
              },
            ],
            [approve()],
          ],
    );
    expect(await runTask(d, task.id)).toBe("completed");
    const changes = scm.published[0]!.input.changes;
    expect(changes.map((c) => c.path)).toEqual(["greet.txt"]);
    expect(new TextDecoder().decode((changes[0] as { content: Uint8Array }).content)).toBe("hi\n");
  });

  it("publishes deletions, new files and executable bits", async () => {
    const task = submit("In PAY/greeter, restructure");
    const d = deps((agent) =>
      agent === "author"
        ? [
            [
              {
                tool: "bash",
                input: {
                  command:
                    "git rm -q greet.txt && mkdir bin && printf '#!/bin/sh\\necho hi\\n' > bin/greet && chmod +x bin/greet",
                  timeout_seconds: null,
                },
              },
            ],
            [submitWork("Restructure")],
          ]
        : [[approve()]],
    );
    expect(await runTask(d, task.id)).toBe("completed");
    const changes = scm.published[0]!.input.changes;
    expect(changes).toContainEqual({ path: "greet.txt", kind: "delete" });
    expect(changes.find((c) => c.path === "bin/greet")).toMatchObject({
      kind: "upsert",
      mode: "100755",
    });
  });

  it("completes without a PR when the author changes nothing", async () => {
    const task = submit("In PAY/greeter, check whether the greeting is hello");
    const d = deps(() => [[submitWork("Nothing to do")]]);
    expect(await runTask(d, task.id)).toBe("completed");
    expect(store.tasks.get(task.id)!.result).toMatchObject({ kind: "no_changes" });
    expect(d.model.runsOf("reviewer")).toBe(0);
    expect(scm.pullRequests).toHaveLength(0);
  });

  it("ends with a patch instead of a PR when the SCM is read-only", async () => {
    scm.canWrite = false;
    const task = submit("In PAY/greeter, say hi");
    const d = deps((agent) =>
      agent === "author" ? [[write("greet.txt", "hi\n")], [submitWork("Say hi")]] : [[approve()]],
    );
    expect(await runTask(d, task.id)).toBe("completed");
    expect(store.tasks.get(task.id)!.result).toMatchObject({ kind: "patch" });
    expect(scm.published).toHaveLength(0);
  });

  it("leaves the PR unassigned when the requester would be its author", async () => {
    scm.botLogin = "dev-login";
    const task = submit("In PAY/greeter, say hi");
    const d = deps((agent) =>
      agent === "author" ? [[write("greet.txt", "hi\n")], [submitWork("Say hi")]] : [[approve()]],
    );
    expect(await runTask(d, task.id)).toBe("completed");
    expect(store.tasks.get(task.id)!.result).toMatchObject({
      kind: "pull_request",
      reviewerRequested: null,
    });
    expect(
      store
        .eventsOf(task.id, "task.log")
        .some((e) => String(e.payload.message).includes("unassigned")),
    ).toBe(true);
  });

  it("marks the task failed with a readable error when an agent never submits", async () => {
    const task = submit("In PAY/greeter, say hi");
    const d = deps(() => [[{ text: "..." }], [{ text: "..." }], [{ text: "..." }]]);
    expect(await runTask(d, task.id)).toBe("failed");
    expect(store.tasks.get(task.id)).toMatchObject({ status: "failed" });
    expect(store.tasks.get(task.id)!.error).toContain("did not submit");
    expect(sandboxes.created.every((sandbox) => sandbox.destroyed)).toBe(true);
  });

  it("stops and marks the task cancelled when the requester cancels mid-run", async () => {
    const task = submit("In PAY/greeter, say hi");
    const controller = new AbortController();
    const d = deps((agent) => {
      if (agent === "author") controller.abort(CANCEL_REASON);
      return [[write("greet.txt", "hi\n")], [submitWork("Say hi")]];
    });
    expect(await runTask(d, task.id, { signal: controller.signal })).toBe("cancelled");
    expect(store.tasks.get(task.id)!.status).toBe("cancelled");
  });

  it("leaves the task untouched when interrupted for another reason, and resumes from the checkpoint", async () => {
    const task = submit("In PAY/greeter, say hi");
    const controller = new AbortController();
    const d = deps((agent) => {
      if (agent === "author") return [[write("greet.txt", "hi\n")], [submitWork("Say hi")]];
      controller.abort("shutdown");
      return [[approve()]];
    });
    // The review turn in flight finishes; the run stops at the next step boundary
    // without touching the task's status.
    expect(await runTask(d, task.id, { signal: controller.signal })).toBe("interrupted");
    expect(store.tasks.get(task.id)).toMatchObject({ status: "running", phase: "publish" });
    expect(scm.pullRequests).toHaveLength(0);

    // A different worker picks it up: new sandbox, same base commit, work restored.
    const d2 = deps(() => []);
    expect(await runTask(d2, task.id)).toBe("completed");
    expect(d2.model.requests).toHaveLength(0);
    expect(sandboxes.created).toHaveLength(2);
    expect(
      new TextDecoder().decode(
        (scm.published[0]!.input.changes[0] as { content: Uint8Array }).content,
      ),
    ).toBe("hi\n");
  });
});
