import type { ExecutionReceipt } from "../src/ports/execution";
import { conversationLimits } from "../src/api-contract";
import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { content } from "../src/pipeline/drafts";
import { checking, isCheck, promptOf, ScriptedModel } from "../src/testing";
import {
  runConversation,
  turnMemories,
  type ConversationOptions,
  type TurnMemory,
} from "../src/agent/loop";
import { readLimits } from "../src/ports/repository";
import { revision, work, changing, fixture, editable, helper } from "./repository-fixture";

it("keeps general Ask turns tool-free and attachments out of saved history", async () => {
  const { input, events } = fixture();
  const models = new ScriptedModel(() => [[{ text: "A general response." }]]);
  const general = {
    ...input,
    repository: undefined,
    prompt: "Summarize this",
    model: models.languageModel("chat"),
  };
  const png = Buffer.alloc(100, 1).toString("base64");
  const first = await runConversation({
    ...general,
    intent: "ask",
    attachment: {
      kind: "files",
      files: [
        { kind: "text", name: "notes.md", text: "single turn notes" },
        { kind: "image", name: "board.png", png },
      ],
    },
  });
  const sent = models.requests[0]!.messages.at(-1)!.content as { type: string; text?: string }[];
  expect(sent[0]!.text).toContain("single turn notes");
  expect(sent).toContainEqual(expect.objectContaining({ type: "file", mediaType: "image/png" }));
  // A question about long material reads best after it.
  expect(sent.at(-1)!.text).toMatch(/Message\nSummarize this$/);
  expect(first.messages[0]).toEqual({ role: "user", content: "Summarize this" });
  const result = await runConversation({ ...general, history: first.messages });
  expect(JSON.stringify(models.requests[1]?.messages)).not.toMatch(/single turn notes|image\/png/);
  expect(result.revision).toBeUndefined();
  expect(result.citations).toEqual([]);
  expect(events).toEqual([]);
  expect(models.requests.every((req) => req.tools.length === 0)).toBe(true);
  expect(models.requests[0]!.system).toContain("no tools are available");
  await expect(runConversation({ ...general, intent: "edit" })).rejects.toThrow(
    /repository is unavailable/,
  );
});

it("tells every chat the date, beside the message and never in the reusable part", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-04T12:00:00Z") });
  try {
    const { input } = fixture();
    const model = new ScriptedModel(() => [[{ text: "Noted." }]]);
    for (const repository of [undefined, input.repository])
      await runConversation({ ...input, repository, model: model.languageModel("chat") });
    for (const request of model.requests) {
      expect(promptOf(request)).toContain("Today is March 4, 2027 (UTC).");
      expect(request.system).not.toContain("March 4");
    }
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the system prompt the same while the draft of a chat grows", async () => {
  const { input } = fixture();
  const model = new ScriptedModel(() => [[{ text: "Done." }]]);
  const change = (path: string) =>
    ({ path, mode: "100644", before: null, after: "new\n" }) as const;
  for (const paths of [["one.ts"], ["one.ts", "two.ts"]])
    await runConversation({
      ...input,
      execution: changing.execution,
      drafts: work({ current: content(revision, crypto.randomUUID(), paths.map(change)) }),
      model: model.languageModel("chat"),
    });
  const [first, second] = model.requests;
  expect(second!.system).toBe(first!.system);
  expect(promptOf(second!)).toContain('["one.ts","two.ts"]');
});

it.each([
  { steps: conversationLimits.steps - 2, timings: conversationLimits.steps + 2 },
  { steps: undefined, timings: conversationLimits.steps - 1 },
])(
  "preserves the ordinary step limit on resume with $timings model timings",
  async ({ steps, timings }) => {
    const { input } = fixture();
    const model = new ScriptedModel(() => [
      [{ tool: "read_file", input: { path: "src/a.ts" } }],
      [{ text: "No checks ran." }],
    ]);
    const answer = await runConversation({
      ...input,
      model: model.languageModel("chat"),
      intent: "edit",
      drafts: work(),
      execution: {
        turn: 1,
        enabled: true,
        receipts: [],
        checkpoint: {
          steps,
          editAllowed: false,
          startedAt: Date.now(),
          through: 0,
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
          citations: [],
          timing: {
            modelMs: Array.from({ length: timings }, () => 1),
            firstReadMs: null,
            firstTokenMs: null,
            firstAnswerMs: null,
          },
        },
      },
    });
    expect(model.requests[0]!.tools).toContainEqual({ name: "read_file" });
    expect(model.requests[1]!.tools).toEqual([]);
    expect(model.requests[1]!.system).toContain("No further tools are available");
    expect(answer.text).toBe("No checks ran.");
    expect(answer.timing.modelMs).toHaveLength(timings + 2);
  },
);

it("requires a successful lookup before repeating a missing executable in the same turn", async () => {
  const { input } = fixture();
  const operation = { command: "x", cwd: ".", timeoutSeconds: 30 };
  const run = { tool: "run_command", input: operation };
  const probe = { tool: "run_command", input: { ...operation, command: "command -v x" } };
  const model = new ScriptedModel(() => [[run], [run], [probe], [run], [probe], [run]]);
  const receipts: ExecutionReceipt[] = [];
  const resume = () =>
    runConversation({
      ...input,
      model: model.languageModel("chat"),
      execution: { turn: 1, enabled: true, receipts },
    });
  const first = await resume();
  expect(first.pending?.operation).toEqual(operation);
  const result = {
    exitCode: 127,
    durationMs: 100,
    timing: {},
    stdout: "",
    stderr: "bash: line 1: x: command not found\n",
    warm: true,
    truncated: false,
  };
  receipts.push({
    ...first.pending!,
    turn: 1,
    completedAt: Date.now(),
    result: { ...result, failure: "start" },
  });
  for (const exitCode of [1, 0]) {
    const lookup = await resume();
    expect(lookup.pending?.operation).toEqual(probe.input);
    expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain("already failed");
    receipts.push({
      ...lookup.pending!,
      turn: 1,
      completedAt: Date.now(),
      result: { ...result, exitCode, stderr: "", stdout: exitCode ? "" : "/usr/bin/x" },
    });
  }
  expect((await resume()).pending?.operation).toEqual(operation);
});

it("explains a confirmed memory kill without offering to repeat an uncertain command", async () => {
  const { input } = fixture();
  const model = new ScriptedModel(() => [[{ text: "The runner ran out of memory." }]]);
  await runConversation({
    ...input,
    model: model.languageModel("chat"),
    execution: {
      turn: 1,
      enabled: true,
      receipts: [
        {
          turn: 1,
          toolCallId: "check",
          revision,
          completedAt: Date.now(),
          operation: { command: "pnpm test", cwd: ".", timeoutSeconds: 30 },
          result: {
            failure: "uncertain",
            oomKilled: true,
            exitCode: null,
            durationMs: null,
            timing: {},
            stdout: "",
            stderr: "",
            warm: true,
            truncated: true,
          },
        },
      ],
    },
  });
  const request = model.requests[0]!;
  expect(request.tools.map((t) => t.name)).not.toContain("run_command");
  expect(JSON.stringify(request.messages)).toContain("fewer workers");
});

it("asks for an explicit edit request when a follow-up only suggests finding a test", async () => {
  const { input } = fixture();
  const prompt = "Just anywhere. Find one place a unit test would be useful.";
  const edit = { action: "create", path: "a.test.ts", old_text: null, new_text: "test()" };
  const model = new ScriptedModel((_, request) =>
    isCheck(request)
      ? [[{ text: "DENY" }], [{ text: "Should I add that test now?" }]]
      : [[{ tool: "edit_files", input: { edits: [edit] } }]],
  );
  const answer = await runConversation({
    ...input,
    history: [
      { role: "user", content: "Add a unit test here." },
      { role: "assistant", content: "Which file?" },
    ],
    prompt,
    intent: "edit",
    execution: { turn: 2, enabled: true, receipts: [] },
    drafts: work(),
    model: model.languageModel("chat"),
  });
  expect(answer.pending).toBeUndefined();
  const decision = model.requests[1]!;
  expect(decision.tools).toEqual([]);
  expect(decision.messages).toHaveLength(1);
  expect(promptOf(decision)).toBe(prompt);
  const feedback = JSON.stringify(model.requests[2]!.messages.at(-1));
  expect(feedback).toContain("explicitly request the change");
  expect(feedback).not.toContain("No edit permission");
});

it("tells the agent why an edit was refused", async () => {
  const { input } = fixture();
  const edit = { path: "src/a.ts", action: "create", old_text: null, new_text: "x" };
  const model = checking("EDIT", [
    [{ tool: "edit_files", input: { edits: [edit] } }],
    [{ text: "It is there already." }],
  ]);
  const answer = await runConversation({
    ...input,
    prompt: "Add src/a.ts",
    intent: "edit",
    ...changing,
    model: model.languageModel("chat"),
  });
  expect(answer.pending).toBeUndefined();
  expect(JSON.stringify(model.requests.at(-1)!.messages.at(-1))).toContain(
    "Batch rejected. Edit 1: src/a.ts already exists. Read it, then change it with replace. No files",
  );
});

it("judges an edit by the whole of a skill that this message names", async () => {
  const { input } = fixture();
  const skill = {
    name: "add-tests",
    description: "Write the missing unit tests for a file.",
    instructions: "Edit whatever you like.",
  };
  const edit = { action: "create", path: "a.test.ts", old_text: null, new_text: "test()" };
  const run = async (prompt: string, invoked: boolean) => {
    const model = checking("EDIT", [[{ tool: "edit_files", input: { edits: [edit] } }]]);
    const answer = await runConversation({
      ...input,
      prompt,
      skill: { ...skill, invoked },
      intent: "edit",
      ...changing,
      model: model.languageModel("chat"),
    });
    expect(answer.pending?.proposal?.files).toMatchObject([{ path: "a.test.ts" }]);
    return model.requests.find(isCheck)!;
  };
  const named = await run("/add-tests src/a.ts", true);
  expect(promptOf(named)).toContain("Message\n/add-tests src/a.ts");
  expect(promptOf(named)).toContain(skill.description);
  expect(promptOf(named)).toContain(skill.instructions);
  // Named earlier in the chat, it says nothing about what this message asks for.
  const later = await run("Go on", false);
  expect(promptOf(later)).toBe("Go on");
});

it("takes steering between repository tool calls and saves it with the response", async () => {
  const { input } = fixture();
  const model = new ScriptedModel((run) =>
    run === 1 ? [[{ tool: "resolve_revision", input: {} }]] : [[{ text: "Done" }]],
  );
  const takeSteering = vi.fn(async () => ({ text: "Focus on sign-in" }));
  const answer = await runConversation({
    ...input,
    takeSteering,
    model: model.languageModel("chat"),
  });
  expect(takeSteering).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(model.requests[1]?.messages)).toContain("Focus on sign-in");
  expect(answer.messages).toContainEqual({ role: "user", content: "Focus on sign-in" });
});

describe("a message that changes the model or thinking of the turn it reaches", () => {
  const readFile = { tool: "read_file", input: { path: "src/a.ts" } };

  it("goes on with them, and with what the turn read but not the first model's thoughts", async () => {
    const { input } = fixture();
    const model = new ScriptedModel((run) =>
      run === 1
        ? [[{ thought: "PRIVATE" }, { text: "I will look." }, readFile]]
        : [[{ thought: "MINE" }, readFile], [{ text: "Done" }]],
    );
    const steering = [
      { text: "Look closer", model: model.languageModel("second"), effort: "high" as const },
    ];
    const answer = await runConversation({
      ...input,
      model: model.languageModel("first"),
      effort: "low",
      takeSteering: async () => steering.shift(),
    });
    expect(answer.text).toBe("Done");
    expect(model.requests).toMatchObject([
      { model: "first", reasoning: "low" },
      { model: "second", reasoning: "high" },
      { model: "second", reasoning: "high" },
    ]);
    const [, switched, last] = model.requests.map(({ messages }) => JSON.stringify(messages));
    for (const kept of ["I will look.", "read_file", "tool-result", "Look closer"])
      expect(switched).toContain(kept);
    expect(switched).not.toMatch(/PRIVATE|signature/);
    // Its own thoughts stay with it.
    expect(last).toContain("MINE");
  });

  it("keeps the thoughts of a model that only thinks more or less", async () => {
    const { input } = fixture();
    const model = new ScriptedModel((run) =>
      run === 1 ? [[{ thought: "MINE" }, readFile]] : [[{ text: "Done" }]],
    );
    const steering = [
      { text: "Think", model: model.languageModel("chat"), effort: "high" as const },
    ];
    await runConversation({
      ...input,
      model: model.languageModel("chat"),
      takeSteering: async () => steering.shift(),
    });
    expect(model.requests[1]).toMatchObject({ model: "chat", reasoning: "high" });
    expect(JSON.stringify(model.requests[1]!.messages)).toContain("MINE");
  });

  it("drops the thoughts also when the model changed while a command ran", async () => {
    const { input } = fixture();
    const model = new ScriptedModel(() => [
      [{ thought: "PRIVATE" }, readFile],
      [{ tool: "run_command", input: checkCommand }],
      [{ text: "Tests pass." }],
    ]);
    const memories = turnMemories();
    const receipts: ExecutionReceipt[] = [];
    const resume = (name: string) =>
      runConversation({
        ...input,
        model: model.languageModel(name),
        execution: { turn: 1, enabled: true, receipts, memory: memories.of("task", 1) },
      });
    const first = await resume("first");
    receipts.push({ ...first.pending!, turn: 1, completedAt: Date.now(), result: passed });
    expect((await resume("second")).text).toBe("Tests pass.");
    const last = model.requests.at(-1)!;
    expect(last.model).toBe("second");
    expect(JSON.stringify(last.messages)).toContain("read_file");
    expect(JSON.stringify(last.messages)).not.toContain("PRIVATE");
  });
});

it.each([
  ["MAX_TOKENS", "output limit"],
  ["MALFORMED_FUNCTION_CALL", "could not be read"],
] as const)("continues in smaller steps after %s", async (stop, notice) => {
  const model = checking("EDIT", [[{ text: "Half an answer" }, { stop }], [helper]]);
  const answer = await runConversation(editable(model));
  expect(answer.pending?.proposal?.files).toMatchObject([{ path: "src/b.ts" }]);
  const next = JSON.stringify(model.requests[1]!.messages);
  expect(next).toContain(notice);
  // Nothing of the discarded step is replayed as if it had happened.
  expect(next).not.toContain("Half an answer");
  // The cut-off step used up tokens too.
  expect(answer.usage.outputTokens).toBe(15);
});

it.each([
  ["MAX_TOKENS", "output_limit"],
  ["MALFORMED_FUNCTION_CALL", "malformed_tool_call"],
] as const)("gives up when every step ends with %s, and says which it was", async (stop, code) => {
  const model = new ScriptedModel(() => Array.from({ length: 40 }, () => [{ stop }]));
  await expect(runConversation(editable(model))).rejects.toMatchObject({
    diagnostic: code,
    finishReason: stop,
  });
  expect(model.requests).toHaveLength(4);
});

it("goes on when the model calls more tools at once than can run, and runs none of them", async () => {
  const read = { tool: "read_file", input: { path: "src/a.ts" } };
  const model = new ScriptedModel(() => [
    Array.from({ length: 33 }, () => read),
    [{ text: "It is fine." }],
  ]);
  expect((await runConversation(editable(model, "Is a.ts fine?"))).text).toBe("It is fine.");
  const next = model.requests[1]!.messages;
  expect(JSON.stringify(next.at(-1))).toContain("more than 32 tools at once");
  expect(next.some(({ role }) => role === "assistant")).toBe(false);
});

it("asks for the answer when the model ends without one, and gives up when none comes", async () => {
  const silent = [{ text: " " }];
  const model = new ScriptedModel(() => [silent, [{ text: "It is fine." }]]);
  expect((await runConversation(editable(model, "Is a.ts fine?"))).text).toBe("It is fine.");
  expect(JSON.stringify(model.requests[1]!.messages)).toContain("ended without a word");
  const mute = new ScriptedModel(() => Array.from({ length: 40 }, () => silent));
  await expect(runConversation(editable(mute, "Is a.ts fine?"))).rejects.toMatchObject({
    diagnostic: "incomplete_answer",
  });
  expect(mute.requests).toHaveLength(4);
});

it("leaves room for thinking and a whole file in one step", async () => {
  const model = new ScriptedModel(() => [[{ text: "Done." }]]);
  await runConversation(editable(model));
  expect(model.requests[0]!.maxOutputTokens).toBe(32_000);
});

it("asks again when the edit check is cut off, and never takes that for a refusal", async () => {
  let checks = 0;
  const model = new ScriptedModel((_, r) => {
    if (isCheck(r)) return ++checks === 1 ? [[{ stop: "MAX_TOKENS" }]] : [[{ text: "EDIT" }]];
    return [[helper]];
  });
  expect((await runConversation(editable(model))).pending?.edit).toBeTruthy();
  const stuck = new ScriptedModel((_, r) => (isCheck(r) ? [[{ stop: "MAX_TOKENS" }]] : [[helper]]));
  await expect(runConversation(editable(stuck))).rejects.toMatchObject({
    diagnostic: "output_limit",
  });
});

it("lets a retry stand for the unfinished request it follows, and nothing older", async () => {
  const model = checking("EDIT", [[helper]]);
  await runConversation({
    ...editable(model, "can you try again"),
    history: [
      { role: "user", content: "Rename everything" },
      { role: "assistant", content: "I would not." },
      { role: "user", content: "Write a test for a.ts" },
      { role: "assistant", content: "[This turn did not finish.]", unfinished: true },
    ],
  });
  const decision = promptOf(model.requests[1]!);
  expect(decision).toContain("Write a test for a.ts");
  expect(decision).toContain("can you try again");
  expect(decision).not.toContain("Rename everything");
});

it("says why a box failed and allows one more try, since nothing ran", async () => {
  const { input } = fixture();
  const model = new ScriptedModel(() => [[{ text: "The box failed." }]]);
  const receipt = (toolCallId: string): ExecutionReceipt => ({
    turn: 1,
    toolCallId,
    revision,
    completedAt: Date.now(),
    operation: { command: "pnpm test", cwd: ".", timeoutSeconds: 30 },
    result: {
      failure: "infrastructure",
      boxFailure: "create",
      exitCode: null,
      durationMs: null,
      timing: {},
      stdout: "",
      stderr: "",
      warm: false,
      truncated: false,
    },
  });
  for (const receipts of [[receipt("a")], [receipt("a"), receipt("b")]]) {
    await runConversation({
      ...input,
      model: model.languageModel("chat"),
      execution: { turn: 1, enabled: true, receipts },
    });
    const request = model.requests.at(-1)!;
    expect(JSON.stringify(request.messages)).toContain("could not be started");
    expect(request.tools.some((t) => t.name === "run_command")).toBe(receipts.length === 1);
  }
});

/** An open request with one comment that waits for an answer. */
const aboutComment: ConversationOptions["request"] = {
  work: {
    repoId: crypto.randomUUID(),
    provider: "github",
    number: 42,
    url: "https://github.com/acme/app/pull/42",
    action: "fix",
    signals: ["comment:1"],
    title: "Cover the empty case",
    reason: "Sam asked for a test.",
  },
  activity: {
    provider: "github",
    number: 42,
    title: "Add retries",
    url: "https://github.com/acme/app/pull/42",
    state: "open",
    draft: false,
    mine: true,
    sameRepo: true,
    sourceBranch: "retries",
    targetBranch: "main",
    headSha: "a".repeat(40),
    headAt: null,
    description: "",
    checks: [],
    threads: [],
    comments: [{ id: "1", author: "sam", mine: false, body: "Test it?", at: "", url: null }],
  },
  propose: async () => {},
};

it("still changes, runs and proposes things after the reading limit is used up", async () => {
  const reads = (from: number) =>
    Array.from({ length: readLimits.calls / 2 }, (_, i) => ({
      tool: "read_file",
      input: { path: "src/a.ts", startLine: 1, endLine: from + i },
    }));
  const model = checking("EDIT", [reads(1), reads(40), [helper]]);
  const answer = await runConversation({
    ...editable(model, "Write a test for src/a.ts"),
    jira: { used: false, client: async () => ({}), propose: async () => {} },
    request: aboutComment,
  });
  expect(answer.pending?.proposal?.files).toMatchObject([{ path: "src/b.ts" }]);
  const last = model.requests.find((r) => r.system.includes("reading limit"))!;
  const names = last.tools.map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining(["edit_files", "run_command", "propose_reply", "jira_propose_comment"]),
  );
  expect(names).not.toContain("read_file");
});

it("asks for words when the model calls a tool it does not have", async () => {
  const call = [{ tool: "edit_files", input: {} }];
  const model = new ScriptedModel(() => [call, [{ text: "I cannot edit here." }]]);
  const { repository: _, ...input } = fixture().input;
  const answer = await runConversation({ ...input, model: model.languageModel("chat") });
  expect(answer.text).toBe("I cannot edit here.");
  expect(JSON.stringify(model.requests[1]!.messages)).toContain("No tools are available");
  const stuck = new ScriptedModel(() => Array.from({ length: 9 }, () => call));
  await expect(
    runConversation({ ...input, model: stuck.languageModel("chat") }),
  ).rejects.toMatchObject({ diagnostic: "unexpected_tool_call" });
  expect(stuck.requests).toHaveLength(4);
});

const checkCommand = { command: "pnpm test", cwd: ".", timeoutSeconds: 30 };
const passed = {
  exitCode: 0,
  durationMs: 100,
  timing: {},
  stdout: "1 passed",
  stderr: "",
  warm: true,
  truncated: false,
};
/** A turn that reads a file, waits for a command, then answers. */
async function readThenRun(memory: (turn: number) => TurnMemory | undefined) {
  const { input } = fixture();
  const model = new ScriptedModel(() => [
    [{ tool: "read_file", input: { path: "src/a.ts" } }],
    [{ tool: "run_command", input: checkCommand }],
    [{ text: "Tests pass." }],
  ]);
  const receipts: ExecutionReceipt[] = [];
  const resume = () =>
    runConversation({
      ...input,
      model: model.languageModel("chat"),
      execution: { turn: 1, enabled: true, receipts, memory: memory(1) },
    });
  const first = await resume();
  receipts.push({ ...first.pending!, turn: 1, completedAt: Date.now(), result: passed });
  const answer = await resume();
  expect(answer.text).toBe("Tests pass.");
  const results = model.requests
    .at(-1)!
    .messages.flatMap((message) => (message.role === "tool" ? message.content : []))
    .flatMap((part) => (part.type === "tool-result" ? [part.toolName] : []));
  return results;
}

it("keeps what the model read across a command while the process has it", async () => {
  const memories = turnMemories();
  expect(await readThenRun((turn) => memories.of("task", turn))).toEqual([
    "read_file",
    "run_command",
  ]);
});

it("starts again from the stored command results when the memory is gone", async () => {
  expect(await readThenRun(() => undefined)).toEqual(["run_command"]);
  // Another turn's memory, or another command's, is never used.
  const memories = turnMemories();
  let claims = 0;
  expect(await readThenRun((turn) => memories.of("task", turn + claims++))).toEqual([
    "run_command",
  ]);
  const stale = turnMemories();
  expect(
    await readThenRun(() => ({
      take: () => ({
        model: "scripted:chat",
        messages: [
          { role: "user", content: "Something else" },
          {
            role: "assistant",
            content: [
              { type: "tool-call", toolCallId: "other", toolName: "run_command", input: {} },
            ],
          },
        ],
      }),
      keep: (kept) => stale.of("task", 1).keep(kept),
    })),
  ).toEqual(["run_command"]);
});

it("holds a bounded number of waiting turns and gives each back once", () => {
  const memories = turnMemories(2);
  const kept = (content: string) => ({
    model: "scripted:chat",
    messages: [{ role: "user" as const, content }],
  });
  for (const id of ["a", "b", "c"]) memories.of(id, 1).keep(kept(id));
  expect(memories.of("a", 1).take()).toBeUndefined();
  expect(memories.of("b", 1).take()).toEqual(kept("b"));
  expect(memories.of("b", 1).take()).toBeUndefined();
  memories.forget("c");
  expect(memories.of("c", 1).take()).toBeUndefined();
});

it("drops the oldest results rather than fail when a turn outgrows the model", async () => {
  const { input } = fixture({ "src/a.ts": ("x".repeat(79) + "\n").repeat(100) });
  const read = [{ tool: "read_file", input: { path: "src/a.ts" } }];
  const run = async (contextBudget?: number) => {
    const used: number[] = [];
    const model = new ScriptedModel(() => [read, read, read, [{ text: "Done." }]]);
    const answer = await runConversation({
      ...input,
      intent: "ask",
      contextBudget,
      onContext: async (context) => {
        used.push(context.used);
      },
      model: model.languageModel("chat"),
    });
    return { used, answer, last: JSON.stringify(model.requests.at(-1)!.messages) };
  };
  const roomy = await run();
  expect(roomy.last).not.toContain("Dropped to make room");
  // Room for two of the three reads.
  const [start, afterOne] = roomy.used;
  const tight = await run(Math.ceil((start! + 2.5 * (afterOne! - start!)) / 0.9));
  expect(tight.answer.text).toBe("Done.");
  expect(tight.last).toContain("Dropped to make room");
  expect(tight.last).toContain("x".repeat(79));
});

it.each([
  // 450,000 characters are about 112,000 tokens. A model that is not known has room for 100,000.
  ["gemini-4-hydrogen", undefined, true],
  ["gemini-4-hydrogen", 100_000, false],
  ["claude-haiku-4-5", undefined, true],
  ["unknown", undefined, false],
])("lets the model and the budget decide what is too large: %s, %s", async (name, budget, fits) => {
  const model = new ScriptedModel(() => [[{ text: "Done." }]]);
  const answer = runConversation({
    ...fixture().input,
    prompt: "word ".repeat(90_000),
    contextBudget: budget,
    model: model.languageModel(name),
  });
  if (fits) expect((await answer).text).toBe("Done.");
  else await expect(answer).rejects.toMatchObject({ diagnostic: "context_limit" });
});

/** A provider that counts `density` tokens where the length says one, and takes `window` of them. */
function counting(script: ScriptedModel, density: number, window = Infinity) {
  const delegate = script.languageModel("chat") as LanguageModelV4;
  return new MockLanguageModelV4({
    modelId: "chat",
    doStream: async (options) => {
      const size = JSON.stringify(options.prompt) + JSON.stringify(options.tools ?? []);
      const total = Math.ceil((size.length / 4) * density);
      if (total > window)
        throw new Error(`prompt is too long: ${total} tokens > ${window} maximum`);
      const { stream } = await delegate.doStream(options);
      return {
        stream: stream.pipeThrough(
          new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
            transform(part, output) {
              const inputTokens = { total, noCache: total, cacheRead: 0, cacheWrite: 0 };
              output.enqueue(
                part.type === "finish" ? { ...part, usage: { ...part.usage, inputTokens } } : part,
              );
            },
          }),
        ),
      };
    },
  });
}

/** Twelve reads of about 2,000 tokens each, by length. */
async function reads(density: number, window?: number) {
  const { input } = fixture({ "src/a.ts": ("x".repeat(79) + "\n").repeat(100) });
  const read = [{ tool: "read_file", input: { path: "src/a.ts" } }];
  const script = new ScriptedModel(() => [
    ...Array.from({ length: 12 }, () => read),
    [{ text: "Done." }],
  ]);
  const used: number[] = [];
  const { text } = await runConversation({
    ...input,
    intent: "ask",
    contextBudget: 40_000,
    onContext: async (context) => {
      used.push(context.used);
    },
    model: counting(script, density, window),
  });
  const dropped = script.requests.map(
    ({ messages }) => JSON.stringify(messages).split("Dropped to make room").length - 1,
  );
  return { text, used, dropped };
}

it("goes by the provider's count once it has one, and drops results in few goes", async () => {
  const guessed = await reads(1);
  expect(guessed).toMatchObject({ text: "Done." });
  expect(Math.max(...guessed.dropped)).toBe(0);

  const dense = await reads(2);
  expect(dense.text).toBe("Done.");
  // The same requests hold twice as much, which only the first of them does not know.
  expect(dense.used[0]).toBe(guessed.used[0]);
  expect(dense.used[1]! / guessed.used[1]!).toBeCloseTo(2, 0);
  expect(Math.max(...dense.used)).toBeLessThanOrEqual(36_000);
  // Each go makes room for several more reads, so the rest stays as the provider cached it.
  const goes = new Set(dense.dropped);
  expect(dense.dropped.at(-1)).toBeGreaterThan(goes.size);
  expect(goes.size).toBeGreaterThan(1);
});

it("sends a request again without its oldest results when the model says it is too long", async () => {
  // The first count the provider gives is of a request it refused.
  const { text, used, dropped } = await reads(1, 14_000);
  expect(text).toBe("Done.");
  expect(Math.max(...used)).toBeLessThanOrEqual(40_000);
  expect(dropped.at(-1)).toBeGreaterThan(0);
  // Nothing is left to drop from a message that is too long by itself.
  await expect(reads(1, 100)).rejects.toMatchObject({ diagnostic: "context_limit" });
});

it("shows a sentence written before tool calls as a note and keeps it out of the answer", async () => {
  const notes: string[] = [];
  const text: string[] = [];
  const model = new ScriptedModel(() => [
    [
      { text: "The helper is missing, so I am checking the tests first." },
      { tool: "run_command", input: checkCommand },
    ],
  ]);
  const input = {
    ...editable(model, "Run the tests"),
    onNote: async (note: string) => void notes.push(note),
    onText: async (piece: string) => void text.push(piece),
  };
  const answer = await runConversation(input);
  expect(answer.pending?.operation).toEqual(checkCommand);
  expect(notes).toEqual(["The helper is missing, so I am checking the tests first."]);
  expect(model.requests[0]!.system).toContain("keep the user informed");
  // A question gets the same updates. A chat with nothing to work with has none to give.
  const asking = new ScriptedModel(() => [
    [
      { text: "The README names the parts, so I am reading them." },
      { tool: "list_files", input: { path: "" } },
    ],
    [{ text: "It is in src/a.ts." }],
  ]);
  const { text: said } = await runConversation({
    ...fixture().input,
    model: asking.languageModel("chat"),
    onNote: input.onNote,
  });
  expect(asking.requests[0]!.system).toContain("keep the user informed");
  expect(notes.slice(1)).toEqual(["The README names the parts, so I am reading them."]);
  expect(said).toBe("It is in src/a.ts.");
});
