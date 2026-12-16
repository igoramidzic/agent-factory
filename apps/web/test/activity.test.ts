import type { EventDto } from "@af/core/api-contract";
import { describe, expect, it } from "vitest";
import { buildTimeline, summarize } from "../src/lib/activity";

let seq = 0;
function event(type: EventDto["type"], payload: Record<string, unknown> = {}): EventDto {
  seq += 1;
  return { seq, taskId: "t", type, payload, createdAt: new Date(seq * 1000).toISOString() };
}

describe("summarize", () => {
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
