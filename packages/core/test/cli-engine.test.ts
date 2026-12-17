import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CliInbox,
  createCliOutputParser,
  extractJson,
  runCliAgent,
  type CliAgentConfig,
} from "../src/agent/cli";
import { AgentError, type AgentEvent } from "../src/agent/loop";
import {
  CANCEL_REASON,
  SHUTDOWN_REASON,
  runTask,
  type PipelineConfig,
  type PipelineDeps,
} from "../src/pipeline/orchestrator";
import { parseState } from "../src/pipeline/state";
import type { Sandbox } from "../src/ports/sandbox";
import { normalizeAuthorSubmission, submitWork } from "../src/review/tools";
import {
  FakeScm,
  InMemoryStore,
  LocalSandboxProvider,
  createGitFixture,
  readFromFixture,
  type GitFixture,
} from "../src/testing";

/**
 * A stand-in for an agent CLI. Each invocation runs the next script written for
 * its role (`author-1.sh`, `author-2.sh`, ... or `author.sh` for all of them) in
 * the repository, and records the prompt and the session it was started with.
 */
const DRIVER = `#!/usr/bin/env bash
dir="$FAKE_AGENT_DIR"
role="$AF_ROLE"
n=$(( $(cat "$dir/$role.count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$dir/$role.count"
cp "$AF_PROMPT_FILE" "$dir/$role-$n.prompt"
printf '%s' "\${AF_SESSION:-}" > "$dir/$role-$n.session"
printf '%s' "\${AF_MODEL:-}" > "$dir/$role-$n.model"
step="$dir/$role-$n.sh"
[ -f "$step" ] || step="$dir/$role.sh"
exec bash "$step"
`;

const AUTHOR_RESULT = (title: string) =>
  JSON.stringify({ title, summary: `Summary of ${title}`, testing: "ran it", responses: [] });
const APPROVE = JSON.stringify({
  verdict: "approve",
  summary: "Looks right.",
  findings: [],
  prior_findings: [],
});

/** One line of Antigravity's stream-json output. */
const step = (update: Record<string, unknown>) =>
  `echo '${JSON.stringify({ event: "step_update", step_update: { conversation_id: "conv-1", ...update } })}'`;
const done = (result: Record<string, unknown> = {}) =>
  `echo '${JSON.stringify({ event: "result", result: { conversation_id: "conv-1", status: "SUCCESS", num_turns: 3, usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 40 }, ...result } })}'`;

let agentDir: string;

async function script(name: string, lines: string[]): Promise<void> {
  await writeFile(path.join(agentDir, `${name}.sh`), `${lines.join("\n")}\n`);
}

async function recorded(name: string): Promise<string> {
  return readFile(path.join(agentDir, name), "utf8");
}

function cli(extra: Partial<CliAgentConfig> = {}): CliAgentConfig {
  const driver = path.join(agentDir, "agent");
  return {
    name: "Fake CLI",
    command: `bash ${driver}`,
    resumeCommand: `bash ${driver}`,
    format: "antigravity",
    check: `test -f ${driver}`,
    env: { FAKE_AGENT_DIR: agentDir },
    timeoutMs: 20_000,
    pty: false,
    ...extra,
  };
}

beforeEach(async () => {
  agentDir = await mkdtemp(path.join(tmpdir(), "af-fake-agent-"));
  await writeFile(path.join(agentDir, "agent"), DRIVER);
});

afterEach(async () => {
  await rm(agentDir, { recursive: true, force: true });
});

describe("agent CLI output", () => {
  const collect = (format: "antigravity" | "text") => {
    const events: AgentEvent[] = [];
    return {
      events,
      parser: createCliOutputParser(format, "author", (event) => events.push(event)),
    };
  };

  it("turns Antigravity's event stream into messages and tool calls", () => {
    const { events, parser } = collect("antigravity");
    const lines = [
      { event: "init", conversation_id: "c1", init: { model: "gemini-test", cwd: "/workspace" } },
      {
        event: "step_update",
        step_update: {
          conversation_id: "c1",
          step_index: 0,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "Looking ",
        },
      },
      {
        event: "step_update",
        step_update: {
          conversation_id: "c1",
          step_index: 0,
          state: "DONE",
          step_type: "agent_response",
          text_delta: "around.",
        },
      },
      {
        event: "step_update",
        step_update: {
          conversation_id: "c1",
          step_index: 1,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: { name: "run_command", parameters: { command: "ls -la\nsecond line" } },
        },
      },
      {
        event: "step_update",
        step_update: {
          conversation_id: "c1",
          step_index: 1,
          state: "DONE",
          step_type: "tool",
          tool_name: "run_command",
          duration_seconds: 1.5,
          tool_info: { name: "run_command", output: "a.txt" },
        },
      },
      {
        event: "step_update",
        step_update: {
          conversation_id: "c1",
          step_index: 2,
          state: "DONE",
          step_type: "tool",
          tool_name: "edit_file",
          duration_seconds: 0.2,
          tool_info: {
            name: "edit_file",
            parameters: { path: "a.txt" },
            error: { type: "X", message: "no such file" },
          },
        },
      },
      {
        event: "result",
        result: {
          conversation_id: "c1",
          status: "SUCCESS",
          response: "All done.",
          num_turns: 4,
          usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 3 },
        },
      },
    ];
    const text = lines.map((line) => JSON.stringify(line)).join("\n");
    // Chunk boundaries fall anywhere, also in the middle of a line.
    parser.feed(text.slice(0, 137));
    parser.feed(`${text.slice(137)}\n`);
    const summary = parser.end();

    expect(events).toEqual([
      { type: "message", role: "author", text: "Looking around." },
      { type: "tool", role: "author", tool: "run_command", stepIndex: 1, summary: "ls -la" },
      {
        type: "tool_result",
        role: "author",
        tool: "run_command",
        stepIndex: 1,
        durationMs: 1500,
        isError: false,
        output: "a.txt",
      },
      { type: "tool", role: "author", tool: "edit_file", stepIndex: 2, summary: "a.txt" },
      {
        type: "tool_result",
        role: "author",
        tool: "edit_file",
        stepIndex: 2,
        durationMs: 200,
        isError: true,
        output: "no such file",
      },
    ]);
    expect(summary).toMatchObject({
      text: "All done.",
      session: "c1",
      model: "gemini-test",
      turns: 4,
      toolCalls: 2,
      toolMs: 1700,
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 3 },
      error: null,
    });
  });

  it("keeps overlapping AGY tools open and reports only agent responses between them", () => {
    const { events, parser } = collect("antigravity");
    const send = (step_update: Record<string, unknown>) =>
      parser.feed(JSON.stringify({ event: "step_update", step_update }) + "\n");
    const tool = { step_type: "tool", tool_name: "run_command" };
    send({
      ...tool,
      step_index: 2,
      state: "ACTIVE",
      tool_info: { parameters: { CommandLine: "pnpm test" } },
    });
    send({
      ...tool,
      step_index: 3,
      state: "ACTIVE",
      tool_info: { parameters: { CommandLine: "pnpm lint" } },
    });
    send({ step_index: 4, step_type: "checkpoint", state: "DONE", text_delta: "internal" });
    send({ step_index: 5, step_type: "agent_response", state: "ACTIVE", text_delta: "Lint " });
    send({ ...tool, step_index: 3, state: "DONE", tool_info: { output: "Clean" } });
    send({ step_index: 5, step_type: "agent_response", state: "DONE", text_delta: "passed." });
    send({ ...tool, step_index: 2, state: "DONE", tool_info: { output: "Passed" } });
    expect(parser.end().toolCalls).toBe(2);
    expect(events).toMatchObject([
      { type: "tool", stepIndex: 2, summary: "pnpm test" },
      { type: "tool", stepIndex: 3, summary: "pnpm lint" },
      { type: "tool_result", stepIndex: 3, output: "Clean" },
      { type: "message", text: "Lint passed." },
      { type: "tool_result", stepIndex: 2, output: "Passed" },
    ]);
  });

  it("reports a run the CLI says failed", () => {
    const { parser } = collect("antigravity");
    parser.feed(
      `${JSON.stringify({ event: "result", result: { status: "ERROR", error: "quota exceeded" } })}\n`,
    );
    expect(parser.end().error).toBe("quota exceeded");
  });

  it("treats plain text as what the agent said", () => {
    const { events, parser } = collect("text");
    parser.feed("first line\nsecond ");
    parser.feed("line\nlast");
    expect(parser.end().text).toBe("first line\n\nsecond line\n\nlast");
    expect(events).toHaveLength(3);
  });

  it("finds a JSON object in prose", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('Here you go:\n```json\n{"a": 2}\n```\nDone.')).toEqual({ a: 2 });
    expect(extractJson('The result is {"a": {"b": 3}} as asked.')).toEqual({ a: { b: 3 } });
    expect(extractJson("nothing here")).toBeUndefined();
  });
});

describe("runCliAgent", () => {
  let sandboxes: LocalSandboxProvider;
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandboxes = new LocalSandboxProvider();
    sandbox = await sandboxes.create();
  });

  afterEach(async () => {
    await sandbox.destroy();
  });

  const run = (extra: Partial<Parameters<typeof runCliAgent<unknown>>[0]> = {}) => {
    const events: AgentEvent[] = [];
    const promise = runCliAgent({
      role: "author",
      cli: cli(),
      sandbox,
      system: "SYSTEM PROMPT",
      prompt: "THE TASK",
      finish: submitWork,
      normalize: normalizeAuthorSubmission,
      onEvent: (event) => void events.push(event),
      ...extra,
    });
    return { events, promise };
  };

  it("runs the CLI in the workdir and reads the result it wrote", async () => {
    await script("author", [
      step({ step_index: 0, state: "DONE", step_type: "agent_response", text_delta: "Working." }),
      "echo changed > file.txt",
      `printf '%s' '${AUTHOR_RESULT("Change the file")}' > "$AF_RESULT_FILE"`,
      done({ response: "Done." }),
    ]);
    const { events, promise } = run({ model: "model-x" });
    const outcome = await promise;

    expect(outcome.result).toMatchObject({ title: "Change the file", testing: "ran it" });
    expect(outcome).toMatchObject({
      session: "conv-1",
      turns: 3,
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 40 },
    });
    expect(events).toEqual([{ type: "message", role: "author", text: "Working." }]);
    expect(new TextDecoder().decode(await sandbox.readFile("file.txt"))).toBe("changed\n");

    const prompt = await recorded("author-1.prompt");
    expect(prompt).toContain("SYSTEM PROMPT");
    expect(prompt).toContain("THE TASK");
    expect(prompt).toContain("How to finish");
    const resultDir = prompt.match(/(\/tmp\/af-agent\.\w+)\/result\.json/)?.[1];
    expect(resultDir).toBeDefined();
    expect(await recorded("author-1.model")).toBe("model-x");
    expect(await recorded("author-1.session")).toBe("");
    // The brief and the result do not stay behind, and never were in the repository.
    await expect(readdir(resultDir!)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await sandbox.exec("git status --porcelain 2>/dev/null; ls")).stdout).not.toContain(
      "result.json",
    );
  });

  it("fills in what a hand-written result leaves out", async () => {
    await script("author", [
      `printf '%s' '{"summary":"Only a summary."}' > "$AF_RESULT_FILE"`,
      done(),
    ]);
    const outcome = await run().promise;
    expect(outcome.result).toEqual({
      type: "chore",
      scope: null,
      title: "",
      summary: "Only a summary.",
      testing: "Not reported.",
      decisions: [],
      questions: [],
      thread_replies: [],
      responses: [],
    });
  });

  it("asks again, in the same conversation, when the agent stops without a result", async () => {
    await script("author-1", [done({ response: "I think I am done." })]);
    await script("author-2", [
      `printf '%s' '${AUTHOR_RESULT("Second try")}' > "$AF_RESULT_FILE"`,
      done(),
    ]);
    const outcome = await run().promise;
    expect(outcome.result).toMatchObject({ title: "Second try" });
    expect(outcome.turns).toBe(6);
    expect(await recorded("author-2.session")).toBe("conv-1");
    const nudge = await recorded("author-2.prompt");
    expect(nudge).toContain("You stopped without handing in a valid result");
    expect(nudge).not.toContain("THE TASK");
  });

  it("accepts a result given in the reply instead of the file", async () => {
    await script("author", [done({ response: `Here it is:\n${AUTHOR_RESULT("Spoken")}` })]);
    const outcome = await run().promise;
    expect(outcome.result).toMatchObject({ title: "Spoken" });
    expect(await readdir(agentDir)).not.toContain("author-2.prompt");
  });

  it("falls back to the agent's last words when given a fallback", async () => {
    await script("author", [done({ response: "I changed the greeting." })]);
    const outcome = await run({
      fallback: (text) => ({ title: "", summary: text, testing: "", responses: [] }),
    }).promise;
    expect(outcome.result).toMatchObject({ summary: "I changed the greeting." });
    // Asked twice more before giving up on the file.
    expect(await recorded("author.count")).toBe("3\n");
  });

  it("fails without a fallback, saying what was wrong", async () => {
    await script("author", [`echo '{"verdict": 5}' > "$AF_RESULT_FILE"`, done()]);
    const failure = await run().promise.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AgentError);
    expect((failure as AgentError).reason).toBe("no_result");
    expect((failure as AgentError).message).toContain("summary");
  });

  it("fails at once when the CLI itself fails", async () => {
    await script("author", ["echo 'authentication required' >&2", "exit 1"]);
    const failure = await run().promise.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AgentError);
    expect((failure as AgentError).message).toContain("Fake CLI failed as author (exit code 1)");
    expect((failure as AgentError).message).toContain("authentication required");
    expect((failure as AgentError).message).toContain("AF_AGENT_ENV");
    expect(await recorded("author.count")).toBe("1\n");
  });

  it("reports the error a run ends with, as agy 1.5 prints it, without asking again", async () => {
    // What the real CLI printed for a key Google refused; it exits 3.
    const refused = {
      event: "result",
      result: {
        conversation_id: "13cc59f3",
        status: "ERROR",
        response: "",
        error: "agent executor error: Error 400, Message: API key not valid.",
        num_turns: 1,
        usage: { input_tokens: 0, output_tokens: 0 },
        finished_reason: "error",
      },
    };
    await script("author", [`echo '${JSON.stringify(refused)}'`, "exit 3"]);
    const failure = await run().promise.catch((error: unknown) => error);
    expect((failure as AgentError).reason).toBe("no_result");
    expect((failure as AgentError).message).toContain("API key not valid");
    expect((failure as AgentError).message).toContain("AF_AGENT_ENV");
    expect(await recorded("author.count")).toBe("1\n");

    // The same when a CLI reports the failure and still exits 0.
    await script("author", [`echo '${JSON.stringify(refused)}'`]);
    const again = await run().promise.catch((error: unknown) => error);
    expect((again as AgentError).message).toContain("API key not valid");
    expect(await recorded("author.count")).toBe("2\n");
  });

  it("starts over from the brief when a resumed conversation cannot be continued", async () => {
    await script("author-1", ["echo 'unknown conversation' >&2", "exit 1"]);
    await script("author-2", [
      `printf '%s' '${AUTHOR_RESULT("Fresh start")}' > "$AF_RESULT_FILE"`,
      done(),
    ]);
    const outcome = await run({ session: "old-conversation" }).promise;
    expect(outcome.result).toMatchObject({ title: "Fresh start" });
    expect(await recorded("author-1.session")).toBe("old-conversation");
    expect(await recorded("author-2.session")).toBe("");
    expect(await recorded("author-2.prompt")).toContain("THE TASK");
  });

  it("stops an invocation that runs too long", async () => {
    await script("author", ["sleep 30"]);
    const failure = await run({ cli: cli({ timeoutMs: 300 }) }).promise.catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AgentError);
    expect((failure as AgentError).reason).toBe("max_turns");
  });

  it("hands a long brief over as a file to read", async () => {
    await script("author", [
      `printf '%s' '${AUTHOR_RESULT("Long")}' > "$AF_RESULT_FILE"`,
      // The brief is still there to be read while the agent runs.
      `grep -c "THE END OF THE TASK" "$(dirname "$AF_PROMPT_FILE")/brief.md" > "$FAKE_AGENT_DIR/brief.count"`,
      done(),
    ]);
    await run({ prompt: `${"x".repeat(120_000)}\nTHE END OF THE TASK` }).promise;
    const prompt = await recorded("author-1.prompt");
    expect(prompt.length).toBeLessThan(1000);
    expect(prompt).toMatch(/Read the file \/tmp\/af-agent\.\w+\/brief\.md/);
    expect(await recorded("brief.count")).toBe("1\n");
  });

  it("stops the agent for a message and starts it again with the message", async () => {
    await script("author-1", [
      step({ step_index: 0, state: "DONE", step_type: "agent_response", text_delta: "Starting." }),
      "echo half > half.txt",
      "sleep 30",
    ]);
    await script("author-2", [
      `printf '%s' '${AUTHOR_RESULT("Steered")}' > "$AF_RESULT_FILE"`,
      done(),
    ]);
    const inbox = new CliInbox();
    const { events, promise } = run({ inbox });
    await expect.poll(() => events.length).toBe(1);
    const delivered = inbox.send("Use tabs, not spaces.");
    const outcome = await promise;

    expect(await delivered).toBe(true);
    expect(outcome.result).toMatchObject({ title: "Steered" });
    const second = await recorded("author-2.prompt");
    expect(second).toContain("<message>\nUse tabs, not spaces.\n</message>");
    expect(second).toContain("still in /tmp/af-agent.");
    expect(await recorded("author-2.session")).toBe("conv-1");
    // A message after the run is over is the caller's to handle.
    expect(await inbox.send("too late")).toBe(false);
  });

  it("gives the whole brief again after a message when the CLI cannot resume", async () => {
    await script("author-1", ["sleep 30"]);
    await script("author-2", [`printf '%s' '${AUTHOR_RESULT("Cold")}' > "$AF_RESULT_FILE"`]);
    const inbox = new CliInbox();
    const { promise } = run({ inbox, cli: cli({ resumeCommand: undefined, format: "text" }) });
    await expect.poll(() => readdir(agentDir)).toContain("author-1.prompt");
    void inbox.send("Also update the docs.");
    await promise;
    const second = await recorded("author-2.prompt");
    expect(second).toContain("Also update the docs.");
    expect(second).toContain("This is a new conversation");
    expect(second).toContain("THE TASK");
  });

  it("stops when the run is aborted", async () => {
    await script("author", ["sleep 30"]);
    const controller = new AbortController();
    const { promise } = run({ signal: controller.signal });
    await expect.poll(() => readdir(agentDir)).toContain("author-1.prompt");
    controller.abort(CANCEL_REASON);
    const failure = await promise.catch((error: unknown) => error);
    expect((failure as AgentError).reason).toBe("aborted");
  });
});

describe("pipeline with an agent CLI", () => {
  const config: PipelineConfig = {
    authorModel: "unused",
    reviewerModel: "unused",
    effort: "low",
    maxReviewRounds: 3,
    maxCheckFixAttempts: 2,
    authorMaxTurns: 10,
    reviewerMaxTurns: 10,
    verifyTimeoutMs: 30_000,
    baseline: "lazy",
    parallelChecks: false,
    branchPrefix: "agent-factory/",
    sandboxImage: "unused",
    messagePollMs: 10,
    authorProgressMs: 50,
  };

  let fixture: GitFixture;
  let store: InMemoryStore;
  let scm: FakeScm;
  let sandboxes: LocalSandboxProvider;

  beforeEach(async () => {
    fixture = await createGitFixture({
      "greet.txt": "hello\n",
      ".agent-factory.yml": 'verify:\n  - "! grep -q broken greet.txt"\n',
    });
    store = new InMemoryStore();
    scm = new FakeScm({ "acme/greeter": fixture });
    sandboxes = new LocalSandboxProvider();
    store.addRepo(store.addTla("PAY", "Payments"), "greeter", "acme/greeter");
  });

  afterEach(async () => {
    await fixture.cleanup();
    await Promise.all(sandboxes.created.map((sandbox) => sandbox.destroy()));
  });

  const deps = (extra: Partial<CliAgentConfig> = {}): PipelineDeps => ({
    store,
    scm,
    sandboxes,
    config,
    cli: cli(extra),
  });

  function submit(prompt: string, options = {}) {
    const task = store.addTask(store.addUser("dev@example.test"), prompt, options);
    const repo = store.repos[0]!;
    task.repoId = repo.id;
    task.tlaId = repo.tlaId;
    return task;
  }

  const author = (title: string, ...work: string[]) => [
    ...work,
    `printf '%s' '${AUTHOR_RESULT(title)}' > "$AF_RESULT_FILE"`,
    done(),
  ];
  const reviewer = (result = APPROVE) => [`printf '%s' '${result}' > "$AF_RESULT_FILE"`, done()];

  it("pushes a branch where the remote has no pull requests, and keeps adding to it", async () => {
    scm.opensPullRequests = false;
    scm.reviewUrl = "https://git.example.test/acme/greeter/-/merge_requests/new?b=1";
    await script(
      "author-1",
      author(
        "Say hi",
        step({
          step_index: 0,
          state: "DONE",
          step_type: "agent_response",
          text_delta: "TASK_TITLE: change greeting\nI will check the greeting.",
        }),
        "echo hi > greet.txt",
      ),
    );
    await script("author-2", author("Say hi there", "echo 'hi there' > greet.txt"));
    await script("reviewer", [
      step({
        step_index: 0,
        state: "DONE",
        step_type: "tool",
        tool_name: "view_file",
        tool_info: { parameters: { AbsolutePath: "/workspace/greet.txt" } },
      }),
      step({
        step_index: 1,
        state: "DONE",
        step_type: "agent_response",
        text_delta: "The greeting matches.",
      }),
      ...reviewer(),
    ]);
    const task = submit("In PAY/greeter, change the greeting to say hi");

    expect(await runTask(deps(), task.id)).toBe("completed");

    const first = store.tasks.get(task.id)!;
    const branch = scm.published[0]!.input.branch;
    expect(branch).toBe("agent-factory/say-hi");
    expect(first.result).toEqual({
      kind: "branch",
      branch,
      commit: scm.published[0]!.commitSha,
      url: scm.reviewUrl,
    });
    expect(first.title).toBe("Change greeting");
    expect(await readFromFixture(fixture, branch, "greet.txt")).toBe("hi");
    expect(scm.pullRequests).toHaveLength(0);
    expect(store.eventsOf(task.id, "pr.opened")).toHaveLength(0);
    expect(store.eventsOf(task.id, "branch.pushed")[0]!.payload).toMatchObject({
      branch,
      updated: false,
      url: scm.reviewUrl,
    });
    // Both agents ran as the CLI, and their progress reached the event stream.
    expect(store.eventsOf(task.id, "agent.message").map((event) => event.payload)).toEqual([
      { role: "author", text: "I will check the greeting." },
      { role: "reviewer", text: "The greeting matches." },
    ]);
    expect(store.eventsOf(task.id, "agent.tool").map((event) => event.payload)).toMatchObject([
      { role: "reviewer", stepIndex: 0, summary: "/workspace/greet.txt" },
      { role: "reviewer", stepIndex: 0, phase: "finished" },
    ]);
    for (const role of ["author", "reviewer"])
      expect(await recorded(`${role}-1.prompt`)).toContain("Between groups of tool calls");
    expect(await recorded("author-1.prompt")).toContain("change the greeting to say hi");
    expect(await recorded("reviewer-1.prompt")).toContain("+hi");
    expect(parseState(first.state).usage.inputTokens).toBe(200);

    await store.postMessage(task.id, "Make it say hi there instead");
    expect(await runTask(deps(), task.id)).toBe("completed");

    expect(scm.published).toHaveLength(2);
    expect(scm.published[1]!.input).toMatchObject({
      branch,
      parents: [scm.published[0]!.commitSha],
    });
    expect(await readFromFixture(fixture, branch, "greet.txt")).toBe("hi there");
    const second = store.tasks.get(task.id)!;
    expect(second.title).toBe("Change greeting");
    expect(second.result).toMatchObject({
      kind: "branch",
      branch,
      commit: scm.published[1]!.commitSha,
    });
    expect(store.eventsOf(task.id, "branch.pushed")[1]!.payload).toMatchObject({ updated: true });
    const followUp = await recorded("author-2.prompt");
    expect(followUp).toContain("Make it say hi there instead");
    expect(followUp).toContain(`existing branch \`${branch}\``);
    expect(followUp).not.toContain("pull request #");
    // A new sandbox, so a new conversation: the whole brief again.
    expect(followUp).toContain("Task from the requester");
    expect(await recorded("author-2.session")).toBe("");
    expect(parseState(second.state).history.map((entry) => entry.outcome)).toEqual([
      `pushed branch ${branch}`,
      `added a commit to branch ${branch}`,
    ]);
  });

  it("opens a pull request where the remote has them", async () => {
    await script("author", author("Say hi", "echo hi > greet.txt"));
    await script("reviewer", reviewer());
    const task = submit("In PAY/greeter, change the greeting to say hi");
    expect(await runTask(deps(), task.id)).toBe("completed");
    expect(store.tasks.get(task.id)!.result).toMatchObject({ kind: "pull_request", number: 1 });
  });

  it("sends the reviewer's findings back to the author in the same conversation", async () => {
    const findings = JSON.stringify({
      verdict: "request_changes",
      summary: "Not yet.",
      findings: [
        { severity: "major", title: "Greeting is lower-case", detail: "See greet.txt:1." },
      ],
    });
    await script("author-1", author("Say hi", "echo hi > greet.txt"));
    await script("author-2", [
      "echo Hi > greet.txt",
      `printf '%s' '${JSON.stringify({ title: "Say Hi", summary: "Capitalised.", testing: "none", responses: [{ finding_id: "R1-F1", action: "fixed", note: "done" }] })}' > "$AF_RESULT_FILE"`,
      done(),
    ]);
    await script("reviewer-1", reviewer(findings));
    await script(
      "reviewer-2",
      reviewer(
        JSON.stringify({
          verdict: "approve",
          summary: "Fixed.",
          prior_findings: [{ id: "R1-F1", status: "resolved", note: "Capitalised now." }],
        }),
      ),
    );
    const task = submit("In PAY/greeter, change the greeting to say hi");

    const outcome = await runTask(deps(), task.id);
    expect(store.tasks.get(task.id)!.error).toBeNull();
    expect(outcome).toBe("completed");

    const branch = scm.published[0]!.input.branch;
    expect(await readFromFixture(fixture, branch, "greet.txt")).toBe("Hi");
    expect(await recorded("author-2.prompt")).toContain("Greeting is lower-case");
    // Same sandbox as the first pass: the author's conversation is resumed.
    expect(await recorded("author-2.session")).toBe("conv-1");
    // The reviewer never resumes anything.
    expect(await recorded("reviewer-2.session")).toBe("");
    expect(parseState(store.tasks.get(task.id)!.state).round).toBe(2);
  });

  it("delivers a message sent while the author works", async () => {
    await script("author-1", [
      step({ step_index: 0, state: "DONE", step_type: "agent_response", text_delta: "Starting." }),
      "sleep 30",
    ]);
    await script("author-2", author("Say hey", "echo hey > greet.txt"));
    await script("reviewer", reviewer());
    const task = submit("In PAY/greeter, change the greeting to say hi");

    const running = runTask(deps(), task.id);
    await expect.poll(() => store.eventsOf(task.id, "agent.message").length).toBe(1);
    await store.postMessage(task.id, "Actually, say hey");
    expect(await running).toBe("completed");

    expect(await recorded("author-2.prompt")).toContain("Actually, say hey");
    expect(await readFromFixture(fixture, scm.published[0]!.input.branch, "greet.txt")).toBe("hey");
    const state = parseState(store.tasks.get(task.id)!.state);
    expect(state.steering).toMatchObject([{ text: "Actually, say hey", seen: true }]);
  });

  it("finishes the pass when the activity log cannot be written while the author works", async () => {
    // The store refuses the progress saves and the log lines about them and about
    // the message, as a store that is briefly unreachable would.
    const appendEvent = store.appendEvent.bind(store);
    store.appendEvent = async (taskId, type, payload) => {
      const message = typeof payload.message === "string" ? payload.message : "";
      if (message.startsWith("Could not save") || message.startsWith("The author has read")) {
        throw new Error("store unreachable");
      }
      return appendEvent(taskId, type, payload);
    };
    const saveCheckpoint = store.saveCheckpoint.bind(store);
    store.saveCheckpoint = async (taskId, checkpoint) => {
      if (checkpoint.patch === "") throw new Error("store unreachable");
      return saveCheckpoint(taskId, checkpoint);
    };
    await script("author-1", [
      step({ step_index: 0, state: "DONE", step_type: "agent_response", text_delta: "Starting." }),
      "sleep 30",
    ]);
    await script("author-2", author("Say hey", "echo hey > greet.txt"));
    await script("reviewer", reviewer());
    const task = submit("In PAY/greeter, change the greeting to say hi");

    const running = runTask(deps(), task.id);
    await expect.poll(() => store.eventsOf(task.id, "agent.message").length).toBe(1);
    await store.postMessage(task.id, "Actually, say hey");
    expect(await running).toBe("completed");
    expect(await readFromFixture(fixture, scm.published[0]!.input.branch, "greet.txt")).toBe("hey");
  });

  it("fails clearly in an image without the agent", async () => {
    const task = submit("In PAY/greeter, change the greeting to say hi");
    expect(await runTask(deps({ check: "command -v no-such-agent-cli" }), task.id)).toBe("failed");
    const failed = store.tasks.get(task.id)!;
    expect(failed.error).toContain("cannot run Fake CLI");
    expect(failed.error).toContain("pnpm sandbox:build");
  });

  it("is cancelled while the agent runs", async () => {
    await script("author", ["sleep 30"]);
    const task = submit("In PAY/greeter, change the greeting to say hi");
    const controller = new AbortController();
    const running = runTask(deps(), task.id, { signal: controller.signal });
    await expect.poll(() => readdir(agentDir)).toContain("author-1.prompt");
    controller.abort(CANCEL_REASON);
    expect(await running).toBe("cancelled");
    expect(store.tasks.get(task.id)!.status).toBe("cancelled");
  });

  it("counts a run stopped from outside as cancelled once cancellation was asked for", async () => {
    // The container is removed under a running task: the agent's command dies.
    await script("author", ["exit 137"]);
    const task = submit("In PAY/greeter, change the greeting to say hi");
    store.tasks.set(task.id, { ...store.tasks.get(task.id)!, cancelRequested: true });
    expect(await runTask(deps(), task.id)).toBe("cancelled");
    expect(store.eventsOf(task.id, "task.failed")).toHaveLength(0);
  });

  it("keeps the work of a pass that a stopping worker interrupts", async () => {
    await script("author-1", ["echo 'half done' > greet.txt", "echo new > extra.txt", "sleep 30"]);
    await script("author-2", author("Say hi", "echo hi > greet.txt"));
    await script("reviewer", reviewer());
    const task = submit("In PAY/greeter, change the greeting to say hi");

    const controller = new AbortController();
    const running = runTask(deps(), task.id, { signal: controller.signal });
    await expect
      .poll(() => store.checkpoints.get(task.id)?.patch ?? "", { timeout: 5000 })
      .toContain("half done");
    controller.abort(SHUTDOWN_REASON);
    expect(await running).toBe("interrupted");
    expect(store.checkpoints.get(task.id)!.patch).toContain("extra.txt");

    // The next worker starts a new sandbox with the files as they were left.
    await script("author-2", [
      'cp greet.txt "$FAKE_AGENT_DIR/greet-on-resume.txt"',
      ...author("Say hi", "echo hi > greet.txt"),
    ]);
    expect(await runTask(deps(), task.id)).toBe("completed");
    expect(await recorded("greet-on-resume.txt")).toBe("half done\n");
    expect(await recorded("author-2.prompt")).toContain("You have already worked on this task");
    const branch = scm.published[0]!.input.branch;
    expect(await readFromFixture(fixture, branch, "greet.txt")).toBe("hi");
    expect(await readFromFixture(fixture, branch, "extra.txt")).toBe("new");
  });

  it("requires a selection for a legacy task even with a single repository", async () => {
    const task = store.addTask(store.addUser("dev@example.test"), "Fix the typo in PAY/greeter");
    expect(await runTask(deps(), task.id)).toBe("awaiting_input");
    expect(store.inputs[0]).toMatchObject({ kind: "repo_confirmation", status: "pending" });
  });
});
