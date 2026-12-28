import type { EventDto } from "@af/core/api-contract";
import { describe, expect, it } from "vitest";
import { summarize } from "../src/lib/activity";
import { threadEntries, updatePreview } from "../src/lib/thread";
import { buildTimeline } from "../src/lib/timeline";
import { toolLabel } from "../src/lib/tool-labels";

let seq = 0;
function event(type: EventDto["type"], payload: Record<string, unknown> = {}): EventDto {
  seq += 1;
  return { seq, taskId: "t", type, payload, createdAt: new Date(seq * 1000).toISOString() };
}

it("replays private file activity separately from checks on the base", () => {
  const executionId = crypto.randomUUID();
  const id = { turn: 3, messageId: "answer-3", toolCallId: "file-1", executionId };
  const revision = { provider: "git", ref: "main", sha: "a".repeat(40) };
  const files = [{ action: "create", path: "test/new.ts" }];
  const requested = event("draft", {
    ...id,
    phase: "requested",
    files,
    revision: crypto.randomUUID(),
  });
  const queued = event("execution", {
    ...id,
    phase: "requested",
    revision,
    operation: { command: "Private file edit", cwd: ".", timeoutSeconds: 90 },
    requestedMs: 20,
  });
  const baseline = event("execution", {
    ...queued.payload,
    executionId: crypto.randomUUID(),
    baseline: true,
    operation: { command: "npm test", cwd: ".", timeoutSeconds: 90 },
  });
  expect(buildTimeline([requested, queued, baseline])).toMatchObject([
    { edits: files },
    { baseline: true, edits: undefined },
  ]);
  const services = event("execution", {
    ...baseline.payload,
    phase: "services",
    services: ["postgres", "redis"],
  });
  expect(buildTimeline([requested, queued, baseline, services])).toMatchObject([
    { edits: files },
    { baseline: true, phase: "services", startingServices: ["postgres", "redis"] },
  ]);
});

describe("buildTimeline", () => {
  it("shows one end for a task cancelled while it waited for an answer", () => {
    expect(
      buildTimeline([
        event("task.completed", { summary: "Choose a package." }),
        event("task.cancelled", { reason: "It no longer runs." }),
      ]),
    ).toMatchObject([
      { kind: "message", role: "author", text: "Choose a package." },
      { kind: "outcome", outcome: "cancelled", text: "It no longer runs." },
    ]);
  });

  it("shows the selected project path instead of a private workspace key", () => {
    expect(
      buildTimeline([
        event("repo.resolved", {
          tla: "gitlab-12345678",
          repo: "tools",
          slug: "team/subgroup/tools",
        }),
      ]),
    ).toMatchObject([{ kind: "repo", target: "team/subgroup/tools" }]);
  });

  it("shows a completion reason once and keeps a separate patch explanation", () => {
    const summary = "**Done**";
    const items = buildTimeline([
      event("task.completed", { summary, result: { kind: "no_changes", reason: summary } }),
      event("task.completed", {
        summary,
        result: { kind: "patch", reason: "Read-only repository." },
      }),
      event("task.completed", { result: { kind: "no_changes", reason: "Nothing to do." } }),
    ]);
    expect(items).toMatchObject([
      { kind: "outcome", text: summary },
      { kind: "outcome", text: "**Done**\n\nRead-only repository." },
      { kind: "outcome", text: "Nothing to do." },
    ]);
  });

  it("attaches each result to the oldest open call of that tool", () => {
    const items = buildTimeline([
      event("agent.tool", { role: "author", tool: "bash", summary: "first" }),
      event("agent.tool", { role: "author", tool: "bash", summary: "second" }),
      event("agent.tool", {
        role: "author",
        tool: "bash",
        phase: "finished",
        exitCode: 1,
        outputTail: "boom",
      }),
      event("agent.tool", { role: "author", tool: "bash", phase: "finished", exitCode: 0 }),
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "tool",
      summary: "first",
      result: { failed: true, output: "boom" },
    });
    expect(items[1]).toMatchObject({
      kind: "tool",
      summary: "second",
      result: { failed: false },
    });
  });

  it("groups consecutive check results and leaves out noise", () => {
    const items = buildTimeline([
      event("task.created", { title: "x" }),
      event("task.status", { status: "running" }),
      event("task.log", { kind: "sandbox.stats", memUsedMb: 1, memTotalMb: 2 }),
      event("task.log", { kind: "changes", message: "x", files: 2, additions: 5, deletions: 1 }),
      event("verify.result", { command: "lint", passed: true }),
      event("verify.result", { command: "test", passed: false, failedOnBase: true }),
      event("task.log", { message: "Publishing." }),
      event("pr.opened", { url: "https://example.test/pr/1", number: 1 }),
      event("task.failed", { error: "No." }),
    ]);
    expect(items.map((item) => item.kind)).toEqual(["checks", "log", "pr", "outcome"]);
    expect(items[0]).toMatchObject({
      checks: [{ command: "lint" }, { command: "test", failedOnBase: true }],
    });
    expect(items[3]).toMatchObject({ outcome: "failed", text: "No." });
  });

  it("reads an old review's verdict and where each of its findings is", () => {
    const [review] = buildTimeline([
      event("review.round", {
        round: 1,
        verdict: "request_changes",
        findings: [
          { id: "F1", severity: "major", title: "Bug", file: "a.ts", line: 3 },
          { file: "b.ts" },
          "not a finding",
        ],
      }),
    ]);
    expect(review).toMatchObject({
      kind: "review",
      review: {
        round: 1,
        verdict: "request_changes",
        findings: [
          { id: "F1", severity: "major", title: "Bug", where: "a.ts:3" },
          { severity: "?", title: "(untitled)", where: "b.ts" },
        ],
      },
    });
  });
});

it("shows stored answers and older plain text answers in the thread", () => {
  expect(
    buildTimeline([
      event("input.answered", { answer: { text: "Use the default" } }),
      event("input.answered", { answer: { choice: "keep" } }),
      event("input.answered", { answer: "Continue" }),
    ]),
  ).toMatchObject([
    { kind: "answer", text: "Use the default" },
    { kind: "answer", text: "keep" },
    { kind: "answer", text: "Continue" },
  ]);
});

it("pairs each clarification with its answer and omits the unused choices on replay", () => {
  const request = event("input.requested", {
    kind: "clarification",
    inputId: "scope",
    options: [],
    question:
      "**Which part?**\n\n- API\n- Worker\n\n**Which checks?**\n\n- Cargo\n- Both\n\n**Any constraints?**",
  });
  const replay = (text: string) =>
    buildTimeline([
      request,
      event("input.answered", {
        inputId: "scope",
        answer: { text },
      }),
    ]);
  expect(replay("1. API\n2. Both\n3. Keep CI green.\nInclude docs.")).toMatchObject([
    {
      kind: "answer",
      text: undefined,
      responses: [
        { question: "Which part?", answer: "API" },
        { question: "Which checks?", answer: "Both" },
        { question: "Any constraints?", answer: "Keep CI green.\nInclude docs." },
      ],
    },
  ]);
  for (const text of ["Keep everything.", "1. API\n3. Cargo\n2. Later"]) {
    expect(replay(text)).toMatchObject([
      {
        responses: [
          {
            question: "Which part?\n\nWhich checks?\n\nAny constraints?",
            answer: text,
          },
        ],
      },
    ]);
  }
});

it("pairs each decision with its finding across rounds and preserves instructions on replay", () => {
  const events = [
    event("review.round", { findings: [{ id: "R1-F1", title: "Include $50 orders?" }] }),
    event("review.round", { findings: [{ id: "R2-F1", title: "Apply discounts?" }] }),
    event("input.requested", {
      inputId: "escalation",
      question: "Two rounds\nV-test [major] Check fails: lint",
    }),
    event("task.log", { message: "Paused" }),
  ];
  expect(buildTimeline(events)).toContainEqual(expect.objectContaining({ kind: "question" }));
  events.push(
    event("input.answered", {
      inputId: "escalation",
      answer: {
        decisions: [
          { findingId: "R2-F1", decision: "fix", note: "Use the discounted price." },
          { findingId: "R1-F1", decision: "accept" },
          { findingId: "V-test", decision: "fix" },
        ],
      },
    }),
  );
  const items = buildTimeline(events);
  expect(items.map((i) => i.kind)).toEqual(["review", "review", "log", "answer"]);
  expect(items.at(-1)).toMatchObject({
    responses: [
      { question: "Apply discounts?", answer: "Use the discounted price." },
      { question: "Include $50 orders?", answer: "Keep as is" },
      { question: "Check fails: lint", answer: "Fix it" },
    ],
  });
});

it("matches option labels by input ID and keeps unmatched answers readable", () => {
  const items = buildTimeline([
    event("input.requested", {
      inputId: "repo",
      question: "Which repo?",
      options: [{ id: "a", label: "Checkout" }],
    }),
    event("input.answered", { inputId: "other", answer: { choice: "a" } }),
    event("input.answered", { inputId: "repo", answer: { choice: "a" } }),
    event("input.answered", {
      answer: { decisions: [null, { findingId: "R4-F3", decision: "accept" }] },
    }),
  ]);
  expect(items).toMatchObject([
    { kind: "answer", text: "a" },
    { kind: "answer", responses: [{ question: "Which repo?", answer: "Checkout" }] },
    { kind: "answer", responses: [{ question: "R4-F3", answer: "Keep as is" }] },
  ]);
});

it("replays the choices shown to the requester and gives custom instructions precedence", () => {
  const prompts = ["A", "B", "C"].map((findingId) => ({
    findingId,
    question: "Question " + findingId,
    accept: "Over $50",
    fix: "At least $50",
  }));
  const items = buildTimeline([
    event("review.round", { decisionPrompts: prompts }),
    event("input.requested", { inputId: "i", question: "Summary" }),
    event("input.answered", {
      inputId: "i",
      answer: {
        decisions: [
          { findingId: "A", decision: "accept" },
          { findingId: "B", decision: "fix" },
          { findingId: "C", decision: "fix", note: "Use $75." },
        ],
      },
    }),
  ]);
  expect(items.at(-1)).toMatchObject({
    responses: [
      { question: "Question A", answer: "Over $50" },
      { question: "Question B", answer: "At least $50" },
      { question: "Question C", answer: "Use $75." },
    ],
  });
});

it("shows an old decision in the words recorded for it, and plainly where none were", () => {
  const recorded = {
    question: "Should we require a change for “Should a $50 order ship free?”?",
    fix: "Yes. Charge shipping.",
    accept: "No. I kept it free.",
  };
  const decide = (findingId: string, decision: "fix" | "accept") =>
    buildTimeline([
      event("review.round", { decisionPrompts: [{ findingId: "A", ...recorded }] }),
      event("input.requested", {
        inputId: "old",
        question:
          "B [major] Which price?\n  Reviewer: Use the total.\n  Author: Disputes it: I used the subtotal.",
      }),
      event("input.answered", {
        inputId: "old",
        answer: { decisions: [{ findingId, decision }] },
      }),
    ]).at(-1);
  const { question, fix, accept } = recorded;
  expect(decide("A", "fix")).toMatchObject({ responses: [{ question, answer: fix }] });
  expect(decide("A", "accept")).toMatchObject({ responses: [{ question, answer: accept }] });
  // What each side argued is not what the person said.
  const plain = { question: "Which price?" };
  expect(decide("B", "fix")).toMatchObject({ responses: [{ ...plain, answer: "Fix it" }] });
  expect(decide("B", "accept")).toMatchObject({ responses: [{ ...plain, answer: "Keep as is" }] });
});

describe("chat activity", () => {
  it("distinguishes a Codebase Analyst lookup from direct repository reads", () => {
    const analyst = { role: "author", tool: "ask_codebase_analyst", toolCallId: "a" };
    const started = event("agent.tool", { ...analyst, phase: "started" });
    const read = event("agent.tool", { role: "author", tool: "read_file", summary: "src/fee.ts" });
    const finished = event("agent.tool", { ...analyst, phase: "finished", isError: false });
    const failed = event("agent.tool", { ...analyst, phase: "finished", isError: true });
    const label = (active: boolean, ...events: EventDto[]) => {
      const [group] = threadEntries(buildTimeline(events)).entries;
      if (group?.kind !== "tools") throw new Error("Expected grouped tools");
      return toolLabel(group.tools, active);
    };
    expect(label(true, started, read)).toBe("Asking Codebase Analyst and reading fee.ts");
    expect(label(false, started, finished)).toBe("Asked Codebase Analyst");
    expect(label(false, started, failed)).toBe("Couldn’t ask Codebase Analyst");
  });

  it("pairs parallel results by step and keeps the earlier call live across commentary", () => {
    const tool = { role: "reviewer", tool: "view_file" };
    const entries = buildTimeline([
      event("step.started", { step: "review" }),
      event("agent.tool", { ...tool, stepIndex: 0, summary: "/src/a.ts" }),
      event("agent.tool", { ...tool, stepIndex: 1, summary: "/src/b.ts" }),
      event("agent.tool", { ...tool, stepIndex: 1, phase: "finished", outputTail: "b" }),
      event("agent.message", { role: "reviewer", text: "One file left." }),
    ]);
    const thread = threadEntries(entries);
    expect(thread.thinking).toBe(false);
    expect(thread.entries[1]).toMatchObject({
      kind: "tools",
      tools: [{ result: undefined }, { result: { output: "b" } }],
    });
    const group = thread.entries[1];
    if (group?.kind !== "tools") throw new Error("Expected grouped tools");
    expect(toolLabel(group.tools, true)).toBe("Reading 2 files");
    expect(
      toolLabel(
        group.tools.filter((tool) => !tool.result),
        true,
      ),
    ).toBe("Reading a.ts");
    expect(
      toolLabel([...group.tools, { ...group.tools[0]!, name: "run_command", summary: "ls" }], true),
    ).toBe("Reading 2 files and running a command");
  });

  it("does not attach results to interrupted passes or shimmer after timing logs", () => {
    const tool = { role: "author", tool: "bash" };
    const items = buildTimeline([
      event("agent.tool", tool),
      event("step.started", { step: "implement" }),
      event("agent.tool", tool),
      event("agent.tool", { ...tool, phase: "finished", exitCode: 0 }),
      event("task.log", { kind: "agent.timing", message: "The author took 3s." }),
    ]);
    expect(items[0]).toMatchObject({ result: undefined });
    expect(items[2]).toMatchObject({ result: { failed: false } });
    expect(threadEntries(items)).toMatchObject({ thinking: false });
    expect(threadEntries(items).entries.map((entry) => entry.kind)).toEqual([
      "tools",
      "agent",
      "tools",
    ]);
  });

  it("folds a closing report into one update without altering the event history", () => {
    const text = "Started the port.\n\n" + "More detail. ".repeat(30);
    const summary = "Ported the adapter.";
    const history = buildTimeline([
      event("agent.message", { role: "author", text }),
      event("step.finished", { step: "implement", summary }),
    ]);
    expect(threadEntries(history)).toMatchObject({
      thinking: false,
      entries: [{ seq: history[0]!.seq, text, submission: summary }],
    });
    expect(history.map((item) => item.kind)).toEqual(["message", "message"]);
    expect(history[0]).not.toHaveProperty("submission");
  });

  it("drops exact repeats but keeps distinct short messages and other agents separate", () => {
    const summary = "The tests passed.";
    const messages = (role: string, text: string) =>
      threadEntries(
        buildTimeline([
          event("agent.message", { role, text }),
          event("step.finished", { step: "implement", summary }),
        ]),
      ).entries;
    expect(messages("author", summary)).toMatchObject([{ text: summary, submitted: true }]);
    expect(messages("author", "Running tests.")).toHaveLength(2);
    expect(messages("reviewer", summary)).toHaveLength(2);
  });

  it("previews long paragraphs and tall lists but leaves brief updates alone", () => {
    expect(updatePreview("All tests pass.")).toBeUndefined();
    expect(updatePreview("- First\n" + "- Next\n".repeat(5))).toBe("- First");
    const long = "The plan is ready. " + "More details ".repeat(35);
    expect(updatePreview(long)).toBe("The plan is ready.");
  });

  it("shows the author's submitted work during review and keeps just one final reply", () => {
    const summary = "Added retry coverage.";
    const events = [
      event("step.started", { step: "implement" }),
      event("step.finished", { step: "implement", summary }),
    ];
    const history = buildTimeline(events);
    expect(history.at(-1)).toMatchObject({ kind: "message", text: summary, role: "author" });
    expect(threadEntries(history).thinking).toBe(false);
    const complete = buildTimeline([...events, event("task.completed", { summary })]);
    expect(complete.map((item) => item.kind)).toEqual(["step", "outcome"]);
    expect(complete.at(-1)).toMatchObject({ text: summary });
  });
});

it("keeps replies outside finished work and excludes the wait for input", () => {
  const history = buildTimeline([
    event("step.started", { step: "setup" }),
    event("input.requested", { inputId: "q", question: "Which file?" }),
    event("task.status", { status: "awaiting_input" }),
    event("input.answered", { inputId: "q", answer: { text: "index.ts" } }),
    event("step.started", { step: "implement" }),
    event("task.failed", { error: "Interrupted" }),
    event("user.message", { text: "Retry" }),
    event("agent.tool", { tool: "read" }),
  ]);
  expect(threadEntries(history)).toMatchObject({
    entries: [
      { kind: "work", durationMs: 1000, items: [{ kind: "setup" }] },
      { kind: "answer" },
      { kind: "work", durationMs: 1000, items: [{ kind: "agent" }] },
      { kind: "outcome", text: "Interrupted" },
      { kind: "user" },
      { kind: "tools" },
    ],
    liveFrom: 5,
  });
});

it("joins private answer batches including whitespace, replaces a lost lease and avoids duplicate final text", () => {
  const messageId = "answer-1";
  const events = [
    event("agent.message", { messageId, text: "interrupted" }),
    event("task.status", { status: "running", messageId }),
    event("agent.message", { messageId, text: "New" }),
    event("agent.message", { messageId, text: " " }),
    event("agent.message", { messageId, text: "answer" }),
  ];
  expect(buildTimeline(events)).toMatchObject([{ kind: "message", text: "New answer" }]);
  expect(
    buildTimeline([...events, event("task.completed", { messageId, summary: "New answer" })]),
  ).toMatchObject([{ kind: "message", text: "New answer" }]);
});

it("replays publication receipts by action, keeping distinct confirmations and the latest result", () => {
  const action = {
    id: crypto.randomUUID(),
    actor: "alex",
    revision: crypto.randomUUID(),
    branch: "work",
    target: "main",
    repository: "demo/app",
    pushed: false,
  };
  const history = [
    event("publication", { ...action, phase: "preparing" }),
    event("publication", { ...action, phase: "queued" }),
  ];
  const complete = { ...action, phase: "published", pushed: true, commit: "a".repeat(40) };
  const next = { ...action, id: crypto.randomUUID(), phase: "preparing" };
  expect(
    buildTimeline([...history, event("publication", complete), event("publication", next)]),
  ).toMatchObject([
    { kind: "publication", receipt: complete },
    { kind: "publication", receipt: next },
  ]);
});

it("marks model and thinking changes on delivered messages and keeps queued choices separate", () => {
  const change = { previousModel: "first", model: "second", effort: "high", text: "Later" };
  const queued = event("message.queued", change);
  expect(summarize([queued]).queuedMessages[0]).toMatchObject({ model: "second", effort: "high" });
  const items = buildTimeline([
    queued,
    event("user.message", { ...change, queuedCount: 1 }),
    event("user.message", {
      ...change,
      previousModel: "second",
      previousEffort: "high",
      effort: "low",
    }),
    event("user.message", { text: "Keep going", previousEffort: "medium", effort: "medium" }),
    event("user.message", { ...change, previousModel: "second", model: "first", steer: true }),
  ]);
  expect(items).toHaveLength(4);
  expect(items[0]).toMatchObject({ kind: "user", modelChange: { from: "first", to: "second" } });
  for (const item of items.slice(1, 3)) expect(item).not.toHaveProperty("modelChange");
  expect(items[1]).toMatchObject({ effortChange: { from: "high", to: "low" } });
  for (const item of [items[0], items[2], items[3]])
    expect(item).not.toHaveProperty("effortChange");
  expect(items[3]).toMatchObject({ steer: true, modelChange: { from: "second", to: "first" } });
});

it("uses recorded chat duration and keeps the next turn's tools live", () => {
  const history = buildTimeline([
    event("agent.tool", { messageId: "first", tool: "read_file" }),
    event("agent.message", { messageId: "first", role: "author", text: "Answer" }),
    event("task.completed", {
      messageId: "first",
      turn: 1,
      summary: "Answer",
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      timing: { totalMs: 8750, firstTokenMs: null, firstReadMs: null, firstAnswerMs: null },
    }),
    event("agent.tool", { messageId: "next", tool: "list_files" }),
  ]);
  expect(threadEntries(history)).toMatchObject({
    entries: [
      { kind: "chatWork", seconds: 9, tools: [{ name: "read_file" }], citations: [] },
      { kind: "message", text: "Answer" },
      { kind: "tools", tools: [{ name: "list_files" }] },
    ],
    liveFrom: 2,
  });
});

describe("sub-agents", () => {
  const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const ref = (n: number, name: string) => ({ taskId: ID(n), name, ordinal: n });
  /** One sub-agent asked for and started, as the service tells it: one after another. */
  const spawn = (n: number, name: string, messageId: string, result?: Record<string, unknown>) => {
    const call = { tool: "spawn_agent", toolCallId: "spawn-" + n, messageId };
    return [
      event("agent.tool", { ...call, phase: "started", summary: "Start sub-agent " + name }),
      event("agent.tool", {
        ...call,
        phase: "finished",
        durationMs: 12,
        isError: false,
        agent: { ...ref(n, name), model: "neon-2" },
        ...result,
      }),
    ];
  };
  const done = (messageId: string, summary: string) =>
    event("task.completed", {
      messageId,
      turn: 1,
      summary,
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      timing: { totalMs: 4000, firstTokenMs: null, firstReadMs: null, firstAnswerMs: null },
    });

  it("gathers the sub-agents a chat starts into one card, apart from its other tool calls", () => {
    const items = buildTimeline([
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a.ts" }),
      ...spawn(0, "Session map", "m"),
      ...spawn(1, "Token audit", "m"),
      ...spawn(2, "Login tests", "m", {
        isError: true,
        agent: undefined,
        error: "This chat already has 3 sub-agents working. Wait for one to finish.",
      }),
    ]);
    expect(items).toMatchObject([
      { kind: "tool", name: "read_file" },
      {
        kind: "agents",
        messageId: "m",
        agents: [
          { name: "Session map", agent: { ...ref(0, "Session map"), model: "neon-2" } },
          { name: "Token audit", agent: ref(1, "Token audit") },
          {
            name: "Login tests",
            failed: true,
            error: "This chat already has 3 sub-agents working. Wait for one to finish.",
          },
        ],
      },
    ]);
    expect(items[1]).not.toHaveProperty("agents.2.agent");
    // An end with no start to go with says nothing.
    expect(buildTimeline(spawn(4, "Lost", "m").slice(1))).toEqual([]);
    // One still being started is neither there nor failed yet.
    const [pending] = buildTimeline(spawn(3, "Docs check", "m").slice(0, 1));
    expect(pending).toMatchObject({ kind: "agents", agents: [{ name: "Docs check" }] });
    expect(pending).not.toHaveProperty("agents.0.agent");
    expect(pending).not.toHaveProperty("agents.0.failed");
  });

  it("keeps the card in view between a finished reply's work and what it said", () => {
    const history = buildTimeline([
      event("user.message", { text: "Map sign-in with sub-agents." }),
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a.ts" }),
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      ...spawn(0, "Session map", "m"),
      ...spawn(1, "Token audit", "m"),
      event("agent.message", { messageId: "m", role: "author", text: "Two are on it." }),
      done("m", "Two are on it."),
    ]);
    const { entries, thinking } = threadEntries(history);
    expect(entries).toMatchObject([
      { kind: "user" },
      // The spawn calls are not counted among the tools the reply used.
      { kind: "chatWork", tools: [{ name: "read_file" }] },
      { kind: "agents", agents: [{ name: "Session map" }, { name: "Token audit" }] },
      { kind: "message", text: "Two are on it." },
    ]);
    expect(thinking).toBe(false);
  });

  it("leaves the card above what its sub-agents sent while the chat was still writing its answer", () => {
    const report = (n: number, name: string, text: string) =>
      event("user.message", {
        text,
        from: { kind: "agent", ...ref(n, name) },
        report: { outcome: "completed", turn: 1 },
      });
    // Quick sub-agents report before the chat that started them has said so.
    const turn = [
      event("user.message", { text: "Name a tower, a tunnel and a bridge." }),
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read names.md" }),
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      ...spawn(0, "tower namer", "m"),
      ...spawn(1, "tunnel namer", "m"),
      ...spawn(2, "bridge namer", "m"),
      report(0, "tower namer", "Spire."),
      report(1, "tunnel namer", "Burrow."),
    ];
    const answer = [
      event("agent.message", { messageId: "m", role: "author", text: "I've started three." }),
      done("m", "I've started three."),
    ];
    const rest = [
      report(2, "bridge namer", "Span."),
      event("agent.message", { messageId: "n", role: "author", text: "Spire, Burrow, Span." }),
      done("n", "Spire, Burrow, Span."),
    ];
    const order = (entries: ReturnType<typeof threadEntries>["entries"]) =>
      entries.map((entry) =>
        entry.kind === "agentMessage"
          ? entry.from.name
          : entry.kind === "agents"
            ? entry.agents.map((spawned) => spawned.name).join(", ")
            : entry.kind === "message"
              ? entry.text
              : entry.kind,
      );
    const card = "tower namer, tunnel namer, bridge namer";
    // While the chat is still at it, everything is in the order it happened.
    expect(order(threadEntries(buildTimeline(turn), true).entries)).toEqual([
      "user",
      "tools",
      card,
      "tower namer",
      "tunnel namer",
    ]);
    // Its answer sums up the work above it, and the card stays where the three were started.
    const finished = [
      "user",
      card,
      "tower namer",
      "tunnel namer",
      "chatWork",
      "I've started three.",
    ];
    expect(order(threadEntries(buildTimeline([...turn, ...answer]), true).entries)).toEqual(
      finished,
    );
    const whole = threadEntries(buildTimeline([...turn, ...answer, ...rest]));
    expect(order(whole.entries)).toEqual([...finished, "bridge namer", "Spire, Burrow, Span."]);
    expect(whole.entries.filter((entry) => entry.kind === "agents")).toHaveLength(1);
    // The same once a later turn of the chat was stopped.
    const stopped = buildTimeline([
      ...turn,
      ...answer,
      ...rest,
      event("user.message", { text: "Another?" }),
      event("task.cancelled", { reason: "Stopped" }),
    ]);
    expect(order(threadEntries(stopped).entries)).toEqual([
      ...finished,
      "bridge namer",
      "Spire, Burrow, Span.",
      "user",
      "outcome",
    ]);
  });

  it("moves the card only for word from the sub-agents it lists", () => {
    const earlier = event("user.message", {
      text: "Done.",
      from: { kind: "agent", ...ref(7, "Docs check") },
      report: { outcome: "completed", turn: 1 },
    });
    // One started by an earlier reply reports while this one starts its own.
    const other = buildTimeline([
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a.ts" }),
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      ...spawn(0, "Session map", "m"),
      earlier,
      event("agent.message", { messageId: "m", role: "author", text: "One is on it." }),
      done("m", "One is on it."),
    ]);
    expect(threadEntries(other).entries.map((entry) => entry.kind)).toEqual([
      "agentMessage",
      "chatWork",
      "agents",
      "message",
    ]);
    // Started at two points with a report between, each card is where its own were started.
    const between = buildTimeline([
      ...spawn(0, "Session map", "m"),
      event("user.message", {
        text: "Sessions last 30 days.",
        from: { kind: "agent", ...ref(0, "Session map") },
        report: { outcome: "completed", turn: 1 },
      }),
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a.ts" }),
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      ...spawn(1, "Token audit", "m"),
      ...spawn(2, "Login tests", "m"),
      event("agent.message", { messageId: "m", role: "author", text: "Two more started." }),
      done("m", "Two more started."),
    ]);
    expect(threadEntries(between).entries).toMatchObject([
      { kind: "agents", agents: [{ name: "Session map" }] },
      { kind: "agentMessage", from: { name: "Session map" } },
      { kind: "agents", agents: [{ name: "Token audit" }, { name: "Login tests" }] },
      { kind: "chatWork", tools: [{ name: "read_file" }] },
      { kind: "message", text: "Two more started." },
    ]);
    // With only work between them, which the answer sums up, they are still one card.
    const apart = [
      ...spawn(0, "Session map", "m"),
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a.ts" }),
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      ...spawn(1, "Token audit", "m"),
      event("user.message", {
        text: "Sessions last 30 days.",
        from: { kind: "agent", ...ref(0, "Session map") },
        report: { outcome: "completed", turn: 1 },
      }),
      event("agent.message", { messageId: "m", role: "author", text: "Both started." }),
      done("m", "Both started."),
    ];
    const one = [
      { kind: "agents", agents: [{ name: "Session map" }, { name: "Token audit" }] },
      { kind: "agentMessage" },
      { kind: "chatWork", tools: [{ name: "read_file" }] },
      { kind: "message", text: "Both started." },
    ];
    expect(threadEntries(buildTimeline(apart)).entries).toMatchObject(one);
    const later = [...apart, event("task.cancelled", { reason: "Stopped" })];
    expect(threadEntries(buildTimeline(later)).entries).toMatchObject([
      ...one,
      { kind: "outcome" },
    ]);
  });

  it("shows the card on its own when a reply did nothing else, and once however it was started", () => {
    const only = buildTimeline([
      ...spawn(0, "Session map", "m"),
      event("agent.message", { messageId: "m", role: "author", text: "One is on it." }),
      done("m", "One is on it."),
    ]);
    expect(threadEntries(only).entries.map((entry) => entry.kind)).toEqual(["agents", "message"]);
    // What it said before starting them is kept, with the work that led to its answer.
    const said = buildTimeline([
      event("agent.message", { messageId: "m", role: "author", text: "Splitting this up." }),
      ...spawn(0, "Session map", "m"),
      done("m", "One is on it."),
    ]);
    expect(threadEntries(said).entries).toMatchObject([
      { kind: "chatWork", narration: "Splitting this up.", tools: [] },
      { kind: "agents" },
      { kind: "message", text: "One is on it." },
    ]);
    // Started at two points of one reply, they are still one card.
    const twice = buildTimeline([
      ...spawn(0, "Session map", "m"),
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a.ts" }),
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      ...spawn(1, "Token audit", "m"),
      event("agent.message", { messageId: "m", role: "author", text: "Both started." }),
      done("m", "Both started."),
    ]);
    expect(twice.filter((item) => item.kind === "agents")).toHaveLength(2);
    expect(threadEntries(twice).entries).toMatchObject([
      { kind: "chatWork", tools: [{ name: "read_file" }] },
      { kind: "agents", agents: [{ name: "Session map" }, { name: "Token audit" }] },
      { kind: "message" },
    ]);
  });

  it("keeps the card out of the line that sums up the work while the chat is still at it", () => {
    const reading = event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a" });
    const live = buildTimeline([
      event("user.message", { text: "Go." }),
      reading,
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      ...spawn(0, "Session map", "m"),
      event("agent.tool", { messageId: "m", tool: "list_files", summary: "List src" }),
    ]);
    expect(threadEntries(live, true)).toMatchObject({
      entries: [
        { kind: "user" },
        { kind: "tools", tools: [{ name: "read_file" }] },
        { kind: "agents", agents: [{ name: "Session map" }] },
      ],
      // What it is at now stands below them all.
      current: { kind: "tools", tools: [{ name: "list_files" }] },
      liveFrom: 1,
      thinking: false,
    });
    // Starting one is work under way: nothing says it is thinking meanwhile.
    const starting = buildTimeline([
      event("user.message", { text: "Go." }),
      ...spawn(0, "Session map", "m").slice(0, 1),
    ]);
    expect(threadEntries(starting, true)).toMatchObject({ liveFrom: 1, thinking: false });
    const started = buildTimeline([
      event("user.message", { text: "Go." }),
      ...spawn(0, "Session map", "m"),
    ]);
    expect(threadEntries(started, true)).toMatchObject({ liveFrom: 1, thinking: true });
  });

  it("folds an abandoned turn's work around the sub-agents it started", () => {
    const history = buildTimeline([
      event("user.message", { text: "Go." }),
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a" }),
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      ...spawn(0, "Session map", "m"),
      event("agent.tool", { messageId: "m", tool: "list_files", summary: "List src" }),
      event("task.cancelled", { reason: "Stopped" }),
    ]);
    expect(threadEntries(history).entries.map((entry) => entry.kind)).toEqual([
      "user",
      "work",
      "agents",
      "work",
      "outcome",
    ]);
  });

  it("reads what a sub-agent sent back under its own name, not as the person's message", () => {
    const from = { kind: "agent", ...ref(0, "Session map") };
    const items = buildTimeline([
      event("user.message", {
        text: "Sessions last 30 days.",
        from,
        report: { outcome: "completed", turn: 1 },
      }),
      event("user.message", { text: "Which branch should I read?", from }),
      event("user.message", { text: "Thanks." }),
    ]);
    expect(items).toMatchObject([
      {
        kind: "agentMessage",
        from: ref(0, "Session map"),
        text: "Sessions last 30 days.",
        report: { outcome: "completed", turn: 1 },
      },
      { kind: "agentMessage", text: "Which branch should I read?", report: undefined },
      { kind: "user", text: "Thanks." },
    ]);
    expect(items[2]).not.toHaveProperty("fromParent");
  });

  it("keeps a chat at work when a sub-agent reports in the middle of its turn", () => {
    const live = buildTimeline([
      event("user.message", { text: "Go." }),
      event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read a" }),
      event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
      event("user.message", {
        text: "Done.",
        from: { kind: "agent", ...ref(0, "Session map") },
        report: { outcome: "completed", turn: 1 },
      }),
    ]);
    expect(threadEntries(live, true)).toMatchObject({
      entries: [{ kind: "user" }, { kind: "tools" }, { kind: "agentMessage" }],
      thinking: true,
    });
    // A report to a chat at rest says nothing about it thinking.
    const idle = buildTimeline([
      event("user.message", {
        text: "Done.",
        from: { kind: "agent", ...ref(0, "Session map") },
        report: { outcome: "failed", turn: 2 },
      }),
    ]);
    expect(threadEntries(idle).thinking).toBe(false);
  });

  it("marks what the main chat's agent wrote to a sub-agent, and how it answered", () => {
    const from = { kind: "parent", taskId: ID(9) };
    const items = buildTimeline([
      event("user.message", { text: "Also check the refresh path.", steer: true, from }),
      event("agent.tool", {
        tool: "message_parent",
        toolCallId: "ask",
        phase: "started",
        summary: "Message the main chat",
      }),
    ]);
    expect(items).toMatchObject([
      { kind: "user", text: "Also check the refresh path.", steer: true, fromParent: true },
      { kind: "tool", name: "message_parent" },
    ]);
  });

  it("leaves a waiting message from another agent out of the person's queue", () => {
    const mine = event("message.queued", { text: "Add a test." });
    const queued = summarize([
      mine,
      event("message.queued", {
        text: "Done.",
        from: { kind: "agent", ...ref(0, "Session map") },
        report: { outcome: "completed", turn: 1 },
      }),
    ]).queuedMessages;
    expect(queued).toMatchObject([{ seq: mine.seq, text: "Add a test." }]);
  });
});
