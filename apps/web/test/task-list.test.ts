import type { TaskDto } from "@af/core/api-contract";
import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { applyTaskChange, PAGE_SIZE, patchPages, type TaskPage } from "../src/lib/task-updates";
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
    expect(nowDoing(pending, "container")).toBe("Starting a box");
    expect(isStarting(pending, undefined)).toBe(false);
    expect(nowDoing(pending, undefined)).toBe("Waiting for a free box");
  });
});

describe("live task cache", () => {
  const mine = ["tasks", "all", "mine"];
  const team = ["tasks", "all", "others"];
  const row = { ...task("a", "running"), pendingInput: null };
  const done = { ...row, status: "completed" as const, updatedAt: "2026-11-03" };
  const initial = {
    pages: [{ tasks: [row], beforeNext: "cursor" }, { tasks: [task("older", "failed")] }],
    pageParams: ["", "cursor"],
  };

  it("patches only matching lists and details, without refetching history", () => {
    const cache = new QueryClient();
    const detail = ["tasks", "detail", row.id];
    cache.setQueryData(mine, initial);
    cache.setQueryData(team, { pages: [{ tasks: [] }], pageParams: [""] });
    cache.setQueryData(detail, row);
    applyTaskChange(cache, { kind: "upsert", task: { ...done, mine: false } });
    expect(cache.getQueryData(detail)).toEqual(row);
    applyTaskChange(cache, { kind: "upsert", task: done });
    applyTaskChange(cache, { kind: "upsert", task: row });
    expect(cache.getQueryData(detail)).toEqual(done);
    const data = cache.getQueryData<InfiniteData<TaskPage>>(mine)!;
    expect(data.pages[0]?.tasks).toEqual([done]);
    expect(data.pages[1]).toBe(initial.pages[1]);
    expect(cache.getQueryState(mine)?.isInvalidated).toBe(false);
    expect(cache.getQueryData(team)).toEqual({ pages: [{ tasks: [] }], pageParams: [""] });
    applyTaskChange(cache, { kind: "deleted", id: row.id, mine: true });
    expect(cache.getQueryState(detail)?.isInvalidated).toBe(true);
    expect(cache.getQueryData<InfiniteData<TaskPage>>(mine)?.pages[0]).toEqual({
      tasks: [],
      beforeNext: "cursor",
    });
  });

  it("replays a change arriving during the snapshot and ignores old sessions", async () => {
    const cache = new QueryClient();
    const fetching = cache.fetchQuery({ queryKey: mine, queryFn: async () => initial });
    applyTaskChange(cache, { kind: "upsert", task: done });
    await fetching;
    expect(cache.getQueryData<InfiniteData<TaskPage>>(mine)?.pages[0]?.tasks).toEqual([done]);
    cache.clear();
    applyTaskChange(cache, { kind: "upsert", task: done });
    expect(cache.getQueryData(mine)).toBeUndefined();
  });

  it("keeps an open chat out of history when a late update follows archive", () => {
    const cache = new QueryClient();
    const detail = ["tasks", "detail", done.id];
    cache.setQueryData(detail, done);
    cache.setQueryData(mine, { pages: [{ tasks: [done] }], pageParams: [""] });
    const archived = { ...done, archivedAt: "2026-11-04", updatedAt: "2026-11-04" };
    applyTaskChange(cache, { kind: "upsert", task: archived });
    const history = () => cache.getQueryData<InfiniteData<TaskPage>>(mine)?.pages[0]?.tasks;
    expect(history()).toEqual([]);
    applyTaskChange(cache, { kind: "upsert", task: done });
    expect(history()).toEqual([]);
    const restored = { ...done, updatedAt: "2026-11-05" };
    applyTaskChange(cache, { kind: "upsert", task: restored });
    expect(history()).toEqual([restored]);
    applyTaskChange(cache, { kind: "upsert", task: archived });
    expect(history()).toEqual([restored]);
  });

  it("drops an archived task from the list and takes it back once restored", () => {
    const listed = { pages: [{ tasks: [row] }], pageParams: [""] };
    const archived = { ...row, archivedAt: "2026-12-20T10:00:00.000Z", updatedAt: "9" };
    const gone = patchPages(listed, { kind: "upsert", task: archived });
    expect(gone.pages[0]?.tasks).toEqual([]);
    const restored = patchPages(gone, { kind: "upsert", task: { ...row, updatedAt: "99" } });
    expect(restored.pages[0]?.tasks.map((t) => t.id)).toEqual([row.id]);
  });

  it("keeps activity, older follow-ups and cursors through new arrivals", () => {
    const tasks = Array.from({ length: PAGE_SIZE }, (_, i) => ({
      ...task(String(i), "completed"),
      createdAt: new Date(100000 - i * 1000).toISOString(),
    }));
    const data = patchPages(
      { pages: [{ tasks }], pageParams: [""] },
      { kind: "upsert", task: row },
    );
    expect(data.pages[0]?.tasks).toHaveLength(PAGE_SIZE);
    expect(data.pages[0]?.beforeNext).toBe(tasks.at(-2)?.createdAt);
    const older = { ...row, id: "old", createdAt: "1960-01-01" };
    const follow = patchPages(data, { kind: "upsert", task: older });
    const activity = patchPages(follow, { kind: "activity", id: "old", mine: true, activity: [] });
    expect(activity.pages[0]?.olderActive).toEqual([{ ...older, activity: [] }]);
    expect(
      patchPages(activity, { kind: "deleted", id: "old", mine: true }).pages[0]?.olderActive,
    ).toEqual([]);
  });

  const PARENT = "11111111-1111-4111-8111-111111111111";
  const parent = { ...row, id: PARENT, title: "Parent" };
  const agent = (id: string, status: TaskDto["status"] = "running") => ({
    ...task(id, status),
    pendingInput: null,
    agent: { parentId: PARENT, name: id, ordinal: 0 },
  });

  it("keeps a sub-agent beside the chat that started it, never as a chat of the page", () => {
    const listed = {
      pages: [{ tasks: [row], beforeNext: "cursor" }, { tasks: [parent] }],
      pageParams: ["", "cursor"],
    };
    // A new one arrives where its chat is, on whichever page that is.
    const started = patchPages(listed, { kind: "upsert", task: agent("map") });
    expect(started.pages.map((page) => page.tasks.map((t) => t.id))).toEqual([["a"], [PARENT]]);
    expect(started.pages[0]?.agents).toBeUndefined();
    expect(started.pages[1]?.agents?.map((t) => t.id)).toEqual(["map"]);
    // What it is doing, and how it ended, replace its row there.
    const reading = [
      { seq: 1, taskId: "map", type: "agent.tool" as const, payload: {}, createdAt: "2026-11-02" },
    ];
    const busy = patchPages(started, {
      kind: "activity",
      id: "map",
      mine: true,
      activity: reading,
    });
    expect(busy.pages[1]?.agents).toEqual([{ ...agent("map"), activity: reading }]);
    const finished = { ...agent("map", "completed"), updatedAt: "2026-11-05" };
    const ended = patchPages(busy, { kind: "upsert", task: finished });
    expect(ended.pages[1]?.agents).toEqual([finished]);
    expect(ended.pages[1]?.tasks.map((t) => t.id)).toEqual([PARENT]);
    // Archived on its own, it leaves. Deleted, likewise.
    const archived = { ...finished, archivedAt: "2026-12-20T10:00:00.000Z", updatedAt: "9" };
    expect(patchPages(ended, { kind: "upsert", task: archived }).pages[1]?.agents).toEqual([]);
    expect(patchPages(ended, { kind: "deleted", id: "map", mine: true }).pages[1]?.agents).toEqual(
      [],
    );
  });

  it("drops a chat's sub-agents with it, so none is left behind as a chat of its own", () => {
    const listed = {
      pages: [{ tasks: [parent, row], agents: [agent("map"), agent("audit", "completed")] }],
      pageParams: [""],
    };
    const archived = { ...parent, archivedAt: "2026-12-20T10:00:00.000Z", updatedAt: "9" };
    for (const change of [
      { kind: "upsert", task: archived } as const,
      { kind: "deleted", id: PARENT, mine: true } as const,
    ]) {
      const gone = patchPages(listed, change);
      expect(gone.pages[0]?.tasks.map((t) => t.id)).toEqual(["a"]);
      expect(gone.pages[0]?.agents).toEqual([]);
    }
    // Another chat leaving takes nothing with it.
    const other = patchPages(listed, { kind: "deleted", id: "a", mine: true });
    expect(other.pages[0]?.agents?.map((t) => t.id)).toEqual(["map", "audit"]);
  });

  it("lists a working sub-agent whose chat is not loaded, and skips one that is over", () => {
    const listed = { pages: [{ tasks: [row] }], pageParams: [""] };
    const working = patchPages(listed, { kind: "upsert", task: agent("map") });
    expect(working.pages[0]?.tasks.map((t) => t.id)).toEqual(["a"]);
    expect(working.pages[0]?.agents?.map((t) => t.id)).toEqual(["map"]);
    expect(patchPages(listed, { kind: "upsert", task: agent("map", "completed") })).toBe(listed);
  });

  it("keeps which chats a chat belongs with when an update does not say", () => {
    const cache = new QueryClient();
    const detail = ["tasks", "detail", PARENT];
    const agents = [
      { taskId: PARENT, name: "map", ordinal: 0, title: "map", status: "running" as const },
    ];
    cache.setQueryData(detail, { ...parent, agents, parent: { id: PARENT, title: "Main" } });
    const update = { ...parent, status: "completed" as const, updatedAt: "2026-11-03" };
    applyTaskChange(cache, { kind: "upsert", task: update });
    expect(cache.getQueryData(detail)).toEqual({
      ...update,
      agents,
      parent: { id: PARENT, title: "Main" },
    });
    // One that does say is taken at its word.
    const none = { ...update, updatedAt: "2026-11-04", agents: [] };
    applyTaskChange(cache, { kind: "upsert", task: none });
    expect(cache.getQueryData(detail)).toEqual({ ...none, parent: { id: PARENT, title: "Main" } });
  });
});
