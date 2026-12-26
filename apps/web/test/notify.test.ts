import type { TaskDto } from "@af/core/api-contract";
import { describe, expect, it } from "vitest";
import { notificationTag, statusSnapshot, taskAlerts, unreadTaskIds } from "../src/lib/notify";

type Task = Pick<TaskDto, "id" | "title" | "status">;

const task = (id: string, status: TaskDto["status"]): Task => ({
  id,
  title: `Task ${id}`,
  status,
});

describe("taskAlerts", () => {
  it("tells nothing on the first load, whatever the states", () => {
    expect(taskAlerts(null, [task("a", "completed"), task("b", "failed")])).toEqual([]);
  });

  it("tells when a task finishes or fails", () => {
    const before = statusSnapshot([task("a", "running"), task("b", "queued")]);
    expect(taskAlerts(before, [task("a", "completed"), task("b", "failed")])).toEqual([
      { id: "a", status: "completed", title: "A task is done", body: "Task a" },
      { id: "b", status: "failed", title: "A task failed", body: "Task b" },
    ]);
  });

  it("tells that a plan waits rather than that the work is done", () => {
    const before = statusSnapshot([task("a", "running")]);
    expect(taskAlerts(before, [{ ...task("a", "completed"), planReady: true }])).toEqual([
      { id: "a", status: "completed", title: "A plan is ready for review", body: "Task a" },
    ]);
  });

  it("says nothing when the state did not change, or changed to something else", () => {
    const before = statusSnapshot([
      task("a", "completed"),
      task("b", "queued"),
      task("c", "running"),
    ]);
    expect(
      taskAlerts(before, [task("a", "completed"), task("b", "running"), task("c", "cancelled")]),
    ).toEqual([]);
  });

  it("says nothing of a task it had not seen before", () => {
    expect(taskAlerts(statusSnapshot([]), [task("a", "completed")])).toEqual([]);
  });

  it("tells again when a chat finishes a follow-up", () => {
    const answered = statusSnapshot([task("a", "completed")]);
    expect(taskAlerts(answered, [task("a", "running")])).toEqual([]);
    const again = statusSnapshot([task("a", "running")]);
    expect(taskAlerts(again, [task("a", "completed")])).toHaveLength(1);
  });

  it("leaves a sub-agent to the chat that started it", () => {
    const agent = { parentId: "a", name: "Session map", ordinal: 0 };
    const sub = (status: TaskDto["status"]) => ({ ...task("b", status), agent });
    const before = statusSnapshot([task("a", "running"), sub("running")]);
    for (const status of ["completed", "failed"] as const)
      expect(taskAlerts(before, [task("a", "running"), sub(status)])).toEqual([]);
    // Its chat still tells of its own changes.
    expect(taskAlerts(before, [task("a", "completed"), sub("completed")])).toMatchObject([
      { id: "a", status: "completed" },
    ]);
  });
});

describe("notificationTag", () => {
  it("is one per task", () => {
    expect(notificationTag("a")).toBe(notificationTag("a"));
    expect(notificationTag("a")).not.toBe(notificationTag("b"));
  });
});

describe("unreadTaskIds", () => {
  const alerts = taskAlerts(statusSnapshot([task("a", "running"), task("b", "running")]), [
    task("a", "completed"),
    task("b", "failed"),
  ]);

  it("keeps updates across polls until the corresponding task or list is visited", () => {
    const unread = unreadTaskIds(new Set(), alerts, false);
    expect([...unread]).toEqual(["a", "b"]);
    expect(unreadTaskIds(unread, [], false, "c")).toEqual(unread);
    expect([...unreadTaskIds(unread, [], false, "a")]).toEqual(["b"]);
    expect(unreadTaskIds(unread, [], true).size).toBe(0);
  });

  it("only marks updates outside the current page unread", () => {
    expect([...unreadTaskIds(new Set(), alerts, false, "b")]).toEqual(["a"]);
    expect(unreadTaskIds(new Set(), alerts, true).size).toBe(0);
  });
});
