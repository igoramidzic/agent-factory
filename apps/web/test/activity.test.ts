import type { EventDto } from "@af/core/api-contract";
import { describe, expect, it } from "vitest";
import { summarize } from "../src/lib/activity";
import { buildTimeline } from "../src/lib/timeline";

let seq = 0;
function event(type: EventDto["type"], payload: Record<string, unknown> = {}): EventDto {
  seq += 1;
  return { seq, taskId: "t", type, payload, createdAt: new Date(seq * 1000).toISOString() };
}

describe("summarize", () => {
  it("names the tool call in flight until it finishes or the turn ends", () => {
    const started = event("agent.tool", { role: "author", tool: "bash", summary: "npm test" });
    const finished = (tool: string) =>
      event("agent.tool", { role: "author", tool, phase: "finished", exitCode: 0 });
    expect(summarize([started]).tool).toEqual({ name: "bash", summary: "npm test" });
    // Another call that ran beside it leaves it be.
    expect(summarize([started, finished("read")]).tool?.name).toBe("bash");
    expect(summarize([started, finished("bash")]).tool).toBeUndefined();
    for (const end of ["task.completed", "task.failed", "task.cancelled"] as const)
      expect(summarize([started, event(end)]).tool).toBeUndefined();
  });

  it("still names a tool call whose payload it does not understand", () => {
    const call = event("agent.tool", { role: 7, tool: null });
    expect(summarize([call]).tool).toEqual({ name: "tool", summary: "" });
  });
});

it("keeps an agent's context out of the timeline, and its last usage once it stops", () => {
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
  const start = event("task.status", { status: "running", messageId: "answer-1" });
  const active = [start, event("task.log", payload)];
  expect(summarize(active).context).toMatchObject({ used: 150, compacting: true });
  expect(buildTimeline(active)).toEqual([]);
  // Another box picking up the same turn does not end the compacting.
  expect(summarize([...active, start]).context).toMatchObject({ compacting: true });
  for (const stop of [
    event("task.status", { status: "queued" }),
    event("task.cancelled"),
    event("task.failed"),
    event("task.completed"),
  ])
    expect(summarize([...active, stop]).context).toMatchObject({ used: 150, compacting: false });
  for (const bad of [{ limit: 0 }, { used: -1 }, { role: "someone" }, { tools: "oops" }]) {
    const unreadable = event("task.log", { ...payload, ...bad });
    expect(summarize([start, unreadable]).context).toBeUndefined();
    expect(summarize([...active, unreadable]).context).toMatchObject({ used: 150 });
  }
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

it("knows of a queued message whether it switches plan mode", () => {
  const events = [
    event("message.queued", { text: "Plan it", planning: true }),
    event("message.queued", { text: "Just do it", planning: false }),
    event("message.queued", { text: "Go on", planning: "yes" }),
  ];
  expect(summarize(events).queuedMessages.map(({ planning }) => planning)).toEqual([
    true,
    false,
    undefined,
  ]);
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
