import type { TaskDto } from "@af/core/api-contract";
import { describe, expect, it } from "vitest";
import { taskList } from "../src/lib/task-list";
import { isStarting, nowDoing } from "../src/lib/steps";

function task(id: string, status: TaskDto["status"], mine = true): TaskDto {
  return {
    id,
    status,
    mine,
    title: id,
    prompt: "Change the default",
    requester: { displayName: mine ? "Sam" : "Casey" },
    phase: "resolve",
    tla: "PAY",
    repo: "ledger",
    repoSlug: null,
    result: null,
    error: null,
    reviewRounds: 0,
    turns: 1,
    createdAt: "2026-11-01",
    updatedAt: "2026-11-01",
    startedAt: null,
    finishedAt: null,
  };
}

describe("task list", () => {
  it("puts personal questions ahead of running and pending work, then recent results", () => {
    const tasks = [
      { ...task("old", "completed"), finishedAt: "2026-11-02" },
      task("waiting", "queued"),
      task("working", "running"),
      { ...task("recent", "failed"), finishedAt: "2026-11-03" },
      task("question", "awaiting_input"),
    ];
    expect(taskList(tasks, "").map((entry) => entry.id)).toEqual([
      "question",
      "working",
      "waiting",
      "recent",
      "old",
    ]);
  });

  it("prioritizes work over questions for other people and searches by owner", () => {
    const tasks = [
      task("question", "awaiting_input", false),
      task("working", "running", false),
      task("mine", "completed"),
    ];
    expect(taskList(tasks, "  CASEY ").map((entry) => entry.id)).toEqual(["working", "question"]);
    expect(taskList(tasks, "ledger")).toHaveLength(3);
    expect(taskList(tasks, "missing")).toHaveLength(0);
  });

  it("keeps the newest version when a task moves between pages or resumes", () => {
    const stopped = task("a", "completed");
    const resumed = { ...task("a", "running"), updatedAt: "2026-11-03" };
    expect(taskList([resumed, stopped, stopped], "")).toEqual([resumed]);
    expect(taskList([stopped, resumed], "")).toEqual([resumed]);
  });

  it("distinguishes startup from waiting for capacity", () => {
    const pending = task("a", "queued");
    expect(isStarting(pending, "container")).toBe(true);
    expect(nowDoing(pending, "container")).toBe("Starting a container");
    expect(isStarting(pending, undefined)).toBe(false);
    expect(nowDoing(pending, undefined)).toBe("Waiting for a free container");
  });
});
