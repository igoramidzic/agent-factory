import type { EventDto } from "@af/core/api-contract";
import { describe, expect, it } from "vitest";
import {
  buildTimeline,
  stageTiming,
  summarize,
  threadEntries,
  toolLabel,
  updatePreview,
} from "../src/lib/activity";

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
  expect(summarize([requested]).step).toBe("draft.requested");
  expect(buildTimeline([requested, queued, baseline])).toMatchObject([
    { edits: files },
    { baseline: true, edits: undefined },
  ]);
  const services = event("execution", {
    ...baseline.payload,
    phase: "services",
    services: ["postgres", "redis"],
  });
  expect(summarize([requested, queued, baseline, services])).toMatchObject({
    step: "execution.services",
    stepStartedAt: services.createdAt,
  });
  expect(buildTimeline([requested, queued, baseline, services])).toMatchObject([
    { edits: files },
    { baseline: true, phase: "services", startingServices: ["postgres", "redis"] },
  ]);
});

describe("summarize", () => {
  it("tracks the active role internally and clears it during checks", () => {
    const steps = ["implement", "verify", "review"].map((step) => event("step.started", { step }));
    expect(steps.map((_, i) => summarize(steps.slice(0, i + 1)).agent)).toEqual([
      "author",
      undefined,
      "reviewer",
    ]);
  });

  it("names the step and the agent at work", () => {
    const activity = summarize([
      event("step.started", { step: "resolve" }),
      event("repo.resolved", { tla: "WEB", repo: "shop" }),
      event("step.started", { step: "implement", pass: 1 }),
      event("agent.message", { role: "author", text: "Reading the code." }),
      event("agent.tool", { role: "author", tool: "bash", summary: "npm test" }),
    ]);
    expect(activity.step).toBe("implement");
    expect(activity.agent).toBe("author");
    expect(activity.lastMessage?.text).toBe("Reading the code.");
    expect(activity.tool).toEqual({
      role: "author",
      name: "bash",
      summary: "npm test",
      running: true,
    });
    expect(activity.toolCalls).toBe(1);
  });

  it("checks the repository without assigning an agent", () => {
    expect(summarize([event("step.started", { step: "resolve" })]).agent).toBeUndefined();
  });

  it("counts tool calls across agents", () => {
    const activity = summarize([
      event("step.started", { step: "resolve" }),
      event("repo.resolved", { tla: "WEB", repo: "shop" }),
      event("agent.tool", { role: "author", tool: "bash" }),
      event("agent.tool", { role: "reviewer", tool: "read" }),
    ]);
    expect(activity.toolCalls).toBe(2);
  });

  it("marks a tool call ended without counting it twice", () => {
    const activity = summarize([
      event("agent.tool", { role: "author", tool: "bash", summary: "ls" }),
      event("agent.tool", { role: "author", tool: "bash", phase: "finished", exitCode: 0 }),
    ]);
    expect(activity.tool?.running).toBe(false);
    expect(activity.toolCalls).toBe(1);
  });

  it("starts the checks again at each verify step and keeps review rounds", () => {
    const activity = summarize([
      event("step.started", { step: "verify" }),
      event("verify.result", { command: "npm test", passed: false }),
      event("step.started", { step: "review", round: 1, maxRounds: 3 }),
      event("review.round", {
        round: 1,
        verdict: "request_changes",
        findings: [{ id: "F1", severity: "major", title: "Bug", file: "a.ts", line: 3 }],
      }),
      event("step.started", { step: "verify" }),
      event("verify.result", { command: "npm test", passed: true }),
    ]);
    expect(activity.checks).toHaveLength(1);
    expect(activity.checks[0]?.passed).toBe(true);
    expect(activity.rounds[0]?.findings[0]).toEqual({
      id: "F1",
      severity: "major",
      title: "Bug",
      where: "a.ts:3",
    });
    expect(activity.reviewRound).toEqual({ round: 1, maxRounds: 3 });
  });

  it("shows nobody working once the task stops", () => {
    const activity = summarize([
      event("step.started", { step: "review", round: 1 }),
      event("agent.tool", { role: "reviewer", tool: "read", summary: "a.ts" }),
      event("task.completed", { summary: "Done." }),
    ]);
    expect(activity.step).toBeUndefined();
    expect(activity.agent).toBeUndefined();
    expect(activity.tool).toBeUndefined();
  });

  it("reads sandbox samples and ignores payloads it does not understand", () => {
    const activity = summarize([
      event("task.log", {
        kind: "sandbox.stats",
        memUsedMb: 512,
        memTotalMb: 2048,
        cpuPercent: 150,
        cpus: 2,
      }),
      event("task.log", { kind: "sandbox.stats", message: "no numbers" }),
      event("agent.tool", { role: 7, tool: null }),
    ]);
    expect(activity.sandbox).toMatchObject({ memUsedMb: 512, memTotalMb: 2048, cpuPercent: 150 });
    expect(activity.tool?.name).toBe("tool");
  });
});

describe("buildTimeline", () => {
  it("shows just one outcome after cancelling a recovered clarification", () => {
    expect(
      buildTimeline([
        event("task.completed", { summary: "Choose a package." }),
        event("task.cancelled"),
      ]),
    ).toMatchObject([
      { kind: "message", role: "author", text: "Choose a package." },
      { kind: "outcome", outcome: "cancelled" },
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
        durationMs: 20,
        outputTail: "boom",
      }),
      event("agent.tool", { role: "author", tool: "bash", phase: "finished", exitCode: 0 }),
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "tool",
      summary: "first",
      result: { status: "exit 1", failed: true, output: "boom" },
    });
    expect(items[1]).toMatchObject({
      kind: "tool",
      summary: "second",
      result: { status: "exit 0", failed: false },
    });
  });

  it("groups consecutive check results and leaves out noise", () => {
    const items = buildTimeline([
      event("task.created", { title: "x" }),
      event("task.status", { status: "running" }),
      event("task.log", { kind: "sandbox.stats", memUsedMb: 1, memTotalMb: 2 }),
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
});

describe("stageTiming", () => {
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();
  const task = {
    createdAt: at(0),
    startedAt: at(4),
    updatedAt: at(4),
    finishedAt: null,
    status: "running",
    phase: "implement",
  } as const;
  const timed = (seconds: number, type: EventDto["type"], payload: EventDto["payload"] = {}) => ({
    ...event(type, payload),
    createdAt: at(seconds),
  });
  const step = (seconds: number, name: string) => timed(seconds, "step.started", { step: name });

  it("grows the active segment from queue through setup, checks and repeated reviews", () => {
    const events = [step(1, "container")];
    expect(stageTiming({ ...task, status: "queued", startedAt: null }, events, 3000)).toEqual({
      stage: "setup",
      durations: { setup: 3000 },
    });
    events.push(
      timed(4, "task.status", { status: "running" }),
      step(5, "resolve"),
      step(6, "workspace"),
      step(8, "setup"),
      step(10, "implement"),
      step(20, "verify"),
      step(25, "review"),
      step(30, "implement"),
      step(34, "review"),
    );
    expect(stageTiming(task, events, 40000)).toEqual({
      stage: "review",
      durations: { setup: 10000, implement: 19000, review: 11000 },
    });
    events.push(step(41, "publish"), timed(45, "task.completed"));
    const done = stageTiming(
      { ...task, status: "completed", phase: "done", finishedAt: at(45) },
      events,
      80000,
    );
    expect(done.durations).toEqual({
      setup: 10000,
      implement: 19000,
      review: 12000,
      publish: 4000,
    });
  });

  it("keeps setup active after the container claims the task", () => {
    const events = [step(1, "container"), timed(4, "task.status", { status: "running" })];
    expect(stageTiming(task, events, 5000)).toEqual({
      stage: "setup",
      durations: { setup: 5000 },
    });
  });

  it("excludes time spent waiting for answers, then counts the next startup", () => {
    const events = [step(4, "workspace"), step(6, "implement"), timed(10, "input.requested")];
    expect(
      stageTiming({ ...task, status: "awaiting_input" }, events, 99000).durations.implement,
    ).toBe(4000);
    events.push(timed(100, "input.answered"), step(103, "workspace"), step(105, "implement"));
    expect(stageTiming(task, events, 106000).durations).toEqual({
      setup: 11000,
      implement: 5000,
    });
  });

  it("ignores malformed and unknown steps and freezes a failure until requeued", () => {
    const events = [
      step(4, "resolve"),
      step(9, "implement"),
      step(10, "unknown"),
      timed(11, "step.started", { step: 2 }),
      timed(12, "task.failed"),
    ];
    expect(stageTiming({ ...task, status: "failed" }, events, 70000).durations).toEqual({
      setup: 9000,
      implement: 3000,
    });
    events.push(
      timed(90, "user.message"),
      timed(90, "task.status", { status: "queued" }),
      step(91, "container"),
    );
    expect(stageTiming({ ...task, status: "queued", phase: "done" }, events, 93000)).toEqual({
      stage: "setup",
      durations: { setup: 3000 },
    });
  });

  it("uses the task timestamps until a history arrives", () => {
    expect(stageTiming({ ...task, status: "cancelled", finishedAt: at(7) }, [], 20000)).toEqual({
      stage: "implement",
      durations: { setup: 4000, implement: 3000 },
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

it("replays older debates without assigning the change decision's Yes to the product question", () => {
  const question = "Should a $50 order ship free?";
  const items = buildTimeline([
    event("review.round", {
      decisionPrompts: [
        {
          findingId: "A",
          question: `Should we require a change for “${question}”?`,
          fix: "Yes. Charge shipping.",
          accept: "No. Ship free.",
        },
      ],
    }),
    event("input.answered", { answer: { decisions: [{ findingId: "A", decision: "fix" }] } }),
    event("input.requested", {
      inputId: "old",
      question: `B [major] ${question}\n  Reviewer: Charge shipping.\n  Author: Disputes it: Ship free.`,
    }),
    event("input.answered", {
      inputId: "old",
      answer: { decisions: [{ findingId: "B", decision: "accept" }] },
    }),
  ]);
  expect(items.slice(-2)).toMatchObject([
    { responses: [{ question, answer: "Charge shipping." }] },
    { responses: [{ question, answer: "Ship free." }] },
  ]);
});

it("cleans up old option wording without rewriting a requester's own instructions", () => {
  const items = buildTimeline([
    event("input.requested", {
      inputId: "old",
      question:
        "A [major] Which price?\n  Reviewer: Use the total.\n  Author: Disputes it: I used the subtotal.",
    }),
    event("input.answered", {
      inputId: "old",
      answer: { decisions: [{ findingId: "A", decision: "accept" }] },
    }),
    event("input.answered", {
      answer: {
        decisions: [{ findingId: "B", decision: "fix", note: "I want to allow coupons." }],
      },
    }),
  ]);
  expect(items).toMatchObject([
    { responses: [{ answer: "Use the subtotal." }] },
    { responses: [{ answer: "I want to allow coupons." }] },
  ]);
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
    const page = { role: "author", tool: "web_fetch", toolCallId: "page" };
    const fetchPage = event("agent.tool", { ...page, phase: "started" });
    expect(label(true, fetchPage)).toBe("Reading the web");
    expect(
      label(false, fetchPage, event("agent.tool", { ...page, phase: "finished", isError: false })),
    ).toBe("Read a web page");
    expect(
      label(false, fetchPage, event("agent.tool", { ...page, phase: "finished", isError: true })),
    ).toBe("Couldn’t read the page");
    const second = { ...page, toolCallId: "other-page" };
    expect(
      label(
        false,
        fetchPage,
        event("agent.tool", { ...page, phase: "finished", isError: true }),
        event("agent.tool", { ...second, phase: "started" }),
        event("agent.tool", { ...second, phase: "finished", isError: false }),
      ),
    ).toBe("Read 1 of 2 web pages");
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
    expect(items[2]).toMatchObject({ result: { status: "exit 0" } });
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

it("keeps only the active agent's context out of the timeline and clears it on stops", () => {
  const payload = {
    kind: "agent.context",
    role: "author",
    used: 150,
    limit: 500,
    instructions: 50,
    messages: 20,
    agent: 50,
    tools: 30,
    estimated: true,
    compacting: true,
  };
  const start = event("step.started", { step: "implement" });
  const active = [start, event("task.log", payload)];
  expect(summarize(active).context).toMatchObject({ used: 150, compacting: true });
  expect(buildTimeline(active)).toEqual(buildTimeline([start]));
  for (const stop of [
    event("task.log", { kind: "agent.timing" }),
    event("step.finished", { step: "implement" }),
    event("task.status", { status: "queued" }),
    event("step.started", { step: "review" }),
    event("input.requested"),
    event("task.cancelled"),
    event("task.failed"),
    event("task.completed"),
  ])
    expect(summarize([...active, stop]).context).toBeUndefined();
  for (const bad of [{ limit: 0 }, { used: -1 }, { role: "reviewer" }, { tools: "oops" }])
    expect(summarize([start, event("task.log", { ...payload, ...bad })]).context).toBeUndefined();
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
  expect(summarize(history).step).toBe("publication.queued");
  const complete = { ...action, phase: "published", pushed: true, commit: "a".repeat(40) };
  const next = { ...action, id: crypto.randomUUID(), phase: "preparing" };
  expect(
    buildTimeline([...history, event("publication", complete), event("publication", next)]),
  ).toMatchObject([
    { kind: "publication", receipt: complete },
    { kind: "publication", receipt: next },
  ]);
});

it("marks only model changes on delivered messages and keeps queued choices separate", () => {
  const change = { previousModel: "first", model: "second", effort: "high", text: "Later" };
  const queued = event("message.queued", change);
  expect(summarize([queued]).queuedMessages[0]).toMatchObject({ model: "second", effort: "high" });
  const items = buildTimeline([
    queued,
    event("user.message", { ...change, queuedCount: 1 }),
    event("user.message", { ...change, previousModel: "second", effort: "low" }),
    event("user.message", { text: "Keep going", effort: "medium" }),
    event("user.message", { ...change, steer: true }),
  ]);
  expect(items).toHaveLength(4);
  expect(items[0]).toMatchObject({ kind: "user", modelChange: { from: "first", to: "second" } });
  for (const item of items.slice(1)) expect(item).not.toHaveProperty("modelChange");
});

it("replays the queue independently of steering until delivery or cancellation", () => {
  const events = [
    event("message.queued", { text: "One" }),
    event("user.message", { text: "Now", steer: true }),
    event("message.queued", { text: "Two" }),
  ];
  expect(summarize(events).queuedMessages.map((m) => m.text)).toEqual(["One", "Two"]);
  expect(
    summarize([
      ...events,
      event("message.removed", { queuedSeq: events[0]!.seq }),
      event("user.message", { queuedSeq: events[2]!.seq, steer: true }),
    ]).queuedMessages,
  ).toEqual([]);
  expect(
    summarize([...events, event("user.message", { text: "One\n\nTwo", queuedCount: 2 })])
      .queuedMessages,
  ).toEqual([]);
  expect(summarize([...events, event("task.cancelled")]).queuedMessages).toEqual([]);
});

it("replays edits at the original queue position with its model settings", () => {
  const middle = event("message.queued", { text: "Same", model: "second", effort: "high" });
  const events = [
    event("message.queued", { text: "Same" }),
    middle,
    event("message.queued", { text: "Last" }),
  ];
  const edit = event("message.edited", { queuedSeq: middle.seq, text: "Changed" });
  expect(summarize([...events, edit]).queuedMessages).toMatchObject([
    { text: "Same" },
    { seq: middle.seq, text: "Changed", model: "second", effort: "high" },
    { text: "Last" },
  ]);
  expect(
    summarize([...events, event("message.removed", { queuedSeq: middle.seq }), edit])
      .queuedMessages,
  ).toHaveLength(2);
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
