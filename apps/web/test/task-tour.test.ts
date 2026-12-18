import { eventSchema, taskSchema } from "@af/core/api-contract";
import { expect, it } from "vitest";
import { buildTimeline, stageTiming, summarize } from "../src/lib/activity";
import { practiceClock, practiceTask, practiceTasks } from "../src/lib/practice-task";
import { stepOn } from "../src/lib/task-tour";

it("places the tour card above the merge request suggestion", () => {
  expect(stepOn("gitlab", "list")).toMatchObject({ target: "suggestion", side: "top" });
});

it("picks up from the nearest step when the browser changes the page", () => {
  expect(stepOn("code", "task")?.id).toBe("code");
  expect(stepOn("code", "list")?.id).toBe("send");
  expect(stepOn("repo", "task")?.id).toBe("asked");
  expect(stepOn("ready", "task")?.id).toBe("result");
  expect(stepOn("done", "list")).toBeUndefined();
});

it("plays each step from where the one before it stopped", () => {
  // Nothing happens while the page itself is explained.
  expect(practiceClock("stages", Infinity)).toBe(practiceClock("container", 0));
  // It waits while the guide makes its way there.
  expect(practiceClock("container", -500)).toBe(practiceClock("container", 0));
  let end = 0;
  for (const step of ["container", "code", "steer", "review", "publish", "result"] as const) {
    expect(practiceClock(step, 0)).toBeGreaterThanOrEqual(end);
    end = practiceClock(step, Infinity);
  }
  expect(practiceTask(0, end).task.status).toBe("completed");
});

it("plays a task the real page understands, straight through to its merge request", () => {
  const sentAt = Date.parse("2026-12-01T10:00:00Z");
  const at = (seconds: number) => {
    const { task, events, now } = practiceTask(sentAt, seconds);
    taskSchema.parse(task);
    events.forEach((event) => eventSchema.parse(event));
    return { task, stage: stageTiming(task, events, now).stage, activity: summarize(events) };
  };
  expect(at(1)).toMatchObject({ task: { status: "queued" }, stage: "setup" });
  expect(at(60)).toMatchObject({ stage: "implement", activity: { agent: "author" } });
  expect(at(125)).toMatchObject({ stage: "review", activity: { agent: "reviewer" } });
  expect(at(150)).toMatchObject({ stage: "publish" });

  const { task, events, now } = practiceTask(sentAt);
  expect(stageTiming(task, events, now).durations).toEqual({
    setup: 18_000,
    implement: 100_000,
    review: 30_000,
    publish: 4_000,
  });
  const items = buildTimeline(events);
  expect(items.flatMap((i) => (i.kind === "review" ? i.review.verdict : []))).toEqual(["approve"]);
  expect(items.every((item) => item.kind !== "tool" || item.result)).toBe(true);
});

it("fills the tour's list with tasks the real rows understand", () => {
  const tasks = practiceTasks(Date.parse("2026-12-01T10:00:00Z"));
  tasks.forEach((task) => taskSchema.parse(task));
  expect(new Set(tasks.map((task) => task.id)).size).toBe(5);
});
