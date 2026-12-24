import type { TaskDto } from "@af/core/api-contract";
import { describe, expect, it } from "vitest";
import {
  countNeedsYou,
  notificationTag,
  statusSnapshot,
  taskAlerts,
  titleWithCount,
  unreadTaskIds,
} from "../src/lib/notify";

type Task = Pick<TaskDto, "id" | "title" | "status" | "mine">;

const task = (id: string, status: TaskDto["status"], mine = true): Task => ({
  id,
  title: `Task ${id}`,
  status,
  mine,
});

describe("taskAlerts", () => {
  it("tells nothing on the first load, whatever the states", () => {
    expect(taskAlerts(null, [task("a", "completed"), task("b", "awaiting_input")])).toEqual([]);
  });

  it("tells when one's own task finishes, fails or needs an answer", () => {
    const before = statusSnapshot([
      task("a", "running"),
      task("b", "running"),
      task("c", "queued"),
    ]);
    const alerts = taskAlerts(before, [
      task("a", "completed"),
      task("b", "failed"),
      task("c", "awaiting_input"),
    ]);
    expect(alerts.map((alert) => [alert.id, alert.status])).toEqual([
      ["a", "completed"],
      ["b", "failed"],
      ["c", "awaiting_input"],
    ]);
    expect(alerts[2]).toMatchObject({ title: "A task needs your answer", body: "Task c" });
  });

  it("says nothing of someone else's task", () => {
    const before = statusSnapshot([task("a", "running", false)]);
    expect(taskAlerts(before, [task("a", "awaiting_input", false)])).toEqual([]);
  });

  it("says nothing when the state did not change, or changed to something else", () => {
    const before = statusSnapshot([
      task("a", "awaiting_input"),
      task("b", "queued"),
      task("c", "running"),
    ]);
    expect(
      taskAlerts(before, [
        task("a", "awaiting_input"),
        task("b", "running"),
        task("c", "cancelled"),
      ]),
    ).toEqual([]);
  });

  it("says nothing of a task it had not seen before", () => {
    expect(taskAlerts(statusSnapshot([]), [task("a", "completed")])).toEqual([]);
  });

  it("tells again when a task needs an answer a second time", () => {
    const first = statusSnapshot([task("a", "awaiting_input")]);
    const second = statusSnapshot([task("a", "running")]);
    expect(taskAlerts(first, [task("a", "running")])).toEqual([]);
    expect(taskAlerts(second, [task("a", "awaiting_input")])).toHaveLength(1);
  });
});

describe("needs you", () => {
  it("counts only one's own tasks waiting on an answer", () => {
    expect(
      countNeedsYou([
        task("a", "awaiting_input"),
        task("b", "awaiting_input", false),
        task("c", "running"),
        task("d", "awaiting_input"),
      ]),
    ).toBe(2);
  });

  it("leaves sub-agents to the chat that started them: no count and no alert", () => {
    const agent = { parentId: "a", name: "Session map", ordinal: 0 };
    const sub = (status: TaskDto["status"]) => ({ ...task("b", status), agent });
    expect(countNeedsYou([task("a", "awaiting_input"), sub("awaiting_input")])).toBe(1);
    const before = statusSnapshot([task("a", "running"), sub("running")]);
    for (const status of ["completed", "failed", "awaiting_input"] as const)
      expect(taskAlerts(before, [task("a", "running"), sub(status)])).toEqual([]);
    // Its chat still tells of its own changes.
    expect(taskAlerts(before, [task("a", "completed"), sub("completed")])).toMatchObject([
      { id: "a", status: "completed" },
    ]);
  });

  it("puts the count in front of the title, and nothing at zero", () => {
    expect(titleWithCount("Agent Factory", 2)).toBe("(2) Agent Factory");
    expect(titleWithCount("Agent Factory", 0)).toBe("Agent Factory");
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
