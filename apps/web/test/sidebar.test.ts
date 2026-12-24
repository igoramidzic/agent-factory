// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import {
  agentsFoldKey,
  chatState,
  foldedState,
  lastActivity,
  nestAgents,
  pressingState,
  readSidebarPrefs,
  saveSidebarPrefs,
  sidebarChats,
  sidebarKey,
  type SidebarPrefs,
} from "../src/lib/sidebar";
import { taskDetail } from "./task-detail";

afterEach(() => localStorage.clear());

const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;

it("groups launches by environment and sorts other chats independently of legacy projects", () => {
  const launch = {
    id: "launch",
    version: 1,
    name: "Launch",
    profile: "auto" as const,
    repositories: [{ tla: "APP", repo: "menu" }],
  };
  const empty = { ...launch, id: "empty", name: "Empty" };
  const tasks = [
    taskDetail({ id: "old", createdAt: at(1), updatedAt: at(2) }),
    taskDetail({ id: "planned", environment: launch, createdAt: at(3), updatedAt: at(3) }),
    taskDetail({ id: "orphan", projectId: "deleted", createdAt: at(4), updatedAt: at(4) }),
    // A follow-up brings an old chat back to the top.
    taskDetail({ id: "revived", environment: launch, createdAt: at(1), updatedAt: at(9) }),
    taskDetail({ id: "fresh", createdAt: at(5), updatedAt: at(5) }),
  ];
  const ids = ({ environments, other }: ReturnType<typeof sidebarChats>) => ({
    environments: environments.map((group) => [group.key, group.tasks.map((task) => task.id)]),
    other: other.map((task) => task.id),
  });
  expect(ids(sidebarChats(tasks, [launch, empty]))).toEqual({
    // A saved environment with no chats is still listed, after those with chats.
    environments: [
      ["environment:launch", ["revived", "planned"]],
      ["environment:empty", []],
    ],
    other: ["fresh", "orphan", "old"],
  });
  expect(sidebarChats([], [empty, launch]).environments).toEqual([
    { key: "environment:empty", saved: empty, name: "Empty", tasks: [] },
    { key: "environment:launch", saved: launch, name: "Launch", tasks: [] },
  ]);
  // Sorted by when they were started, the follow-up no longer counts.
  expect(ids(sidebarChats(tasks, [launch], "created"))).toEqual({
    environments: [["environment:launch", ["planned", "revived"]]],
    other: ["fresh", "orphan", "old"],
  });
});

it("uses the newest snapshot name after deletion and never merges distinct IDs sharing a name", () => {
  const older = {
    id: "a",
    name: "Old",
    version: 1,
    profile: "node" as const,
    repositories: [{ tla: "API", repo: "service" }],
  };
  const newer = { ...older, name: "Checkout", version: 2 };
  const chats = [
    taskDetail({ id: "recent", updatedAt: at(5), createdAt: at(5), environment: older }),
    taskDetail({ id: "older", updatedAt: at(3), createdAt: at(3), environment: newer }),
    taskDetail({
      id: "other",
      updatedAt: at(1),
      createdAt: at(1),
      environment: { ...newer, id: "b" },
    }),
  ];
  const history = sidebarChats(chats);
  expect(history.environments).toEqual([
    { key: "environment:a", name: "Checkout", tasks: chats.slice(0, 2) },
    { key: "environment:b", name: "Checkout", tasks: chats.slice(2) },
  ]);
  expect(
    sidebarChats(chats, [{ ...newer, version: 3, name: "Current" }]).environments.map(
      (group) => group.name,
    ),
  ).toEqual(["Current", "Checkout"]);
  expect(chats[0]!.environment?.name).toBe("Old");
  expect(chats[1]!.environment?.version).toBe(2);
});

it("lists a chat once, as it was last told, when it arrives twice", () => {
  const stale = taskDetail({ id: "same", title: "Before", status: "running", updatedAt: at(2) });
  const fresh = { ...stale, title: "After", status: "completed" as const, updatedAt: at(3) };
  for (const order of [
    [stale, fresh],
    [fresh, stale],
  ])
    expect(sidebarChats(order)).toEqual({ environments: [], other: [fresh] });
  expect(sidebarChats([])).toEqual({ environments: [], other: [] });
});

it("takes the later of when a chat was made and when it last changed", () => {
  expect(lastActivity({ createdAt: at(2), updatedAt: at(5) })).toBe(at(5));
  expect(lastActivity({ createdAt: at(5), updatedAt: at(2) })).toBe(at(5));
});

it("says what each chat needs, and counts a result as news until it is opened", () => {
  const seen = { since: at(1), seen: { read: at(5) } };
  const state = (overrides: Parameters<typeof taskDetail>[0], open = false) =>
    chatState(taskDetail({ finishedAt: null, ...overrides }), seen, open);

  expect(state({ status: "awaiting_input" })).toBe("needs-you");
  expect(state({ status: "completed", unansweredQuestions: "Which one?" })).toBe("needs-you");
  expect(state({ status: "awaiting_input", mine: false })).toBe("waiting");
  expect(state({ status: "running" })).toBe("working");
  expect(state({ status: "queued" })).toBe("queued");
  expect(state({ status: "cancelled", finishedAt: at(5) })).toBe("cancelled");

  expect(state({ status: "completed", finishedAt: at(5) })).toBe("new-result");
  expect(state({ status: "failed", finishedAt: at(5) })).toBe("new-failure");
  // The chat on screen is being read, and one read before stays read.
  expect(state({ status: "completed", finishedAt: at(5) }, true)).toBe("done");
  expect(state({ status: "failed", finishedAt: at(5) }, true)).toBe("failed");
  expect(state({ id: "read", status: "completed", finishedAt: at(5) })).toBe("done");
  // Someone else's result, and one from before the first visit, are not news.
  expect(state({ status: "completed", finishedAt: at(5), mine: false })).toBe("done");
  expect(
    chatState(
      taskDetail({ status: "failed", finishedAt: at(5) }),
      {
        since: at(9),
        seen: {},
      },
      false,
    ),
  ).toBe("failed");
});

it("speaks for a folded group with its most pressing chat", () => {
  const order = ["needs-you", "new-failure", "new-result", "working", "queued", "failed"] as const;
  for (const [index, state] of order.entries())
    expect(pressingState(["done", ...order.slice(index).toReversed()])).toBe(state);
  expect(pressingState(["done", "cancelled"])).toBeUndefined();
  expect(pressingState([])).toBeUndefined();
});

it("remembers the sidebar per person and deployment, and survives anything else in storage", () => {
  const key = sidebarKey("https://boxes.example", "me");
  expect(key).not.toBe(sidebarKey("https://boxes.example", "you"));
  expect(key).not.toBe(sidebarKey("https://other.example", "me"));
  const fresh = { collapsed: false, folded: [], sort: "updated" };
  expect(readSidebarPrefs(key)).toEqual(fresh);

  const chosen: SidebarPrefs = { collapsed: true, folded: ["project:a"], sort: "created" };
  saveSidebarPrefs(key, chosen);
  expect(readSidebarPrefs(key)).toEqual(chosen);
  expect(readSidebarPrefs(sidebarKey("https://boxes.example", "you")).collapsed).toBe(false);

  localStorage.setItem(
    key,
    JSON.stringify({ collapsed: "yes", folded: ["a", 7, null], sort: "alphabetical" }),
  );
  expect(readSidebarPrefs(key)).toEqual({ ...fresh, folded: ["a"] });
  localStorage.setItem(key, JSON.stringify({ folded: "all" }));
  expect(readSidebarPrefs(key)).toEqual(fresh);
  for (const broken of ["{", "7", "null"]) {
    localStorage.setItem(key, broken);
    expect(readSidebarPrefs(key)).toEqual(fresh);
  }
});

const PARENT = "11111111-1111-4111-8111-111111111111";
const agent = (id: string, ordinal: number, overrides: Parameters<typeof taskDetail>[0] = {}) =>
  taskDetail({
    id,
    title: id,
    workflow: "conversation",
    agent: { parentId: PARENT, name: id, ordinal },
    ...overrides,
  });

it("lists sub-agents under the chat that started them, oldest first, and nowhere else", () => {
  const parent = taskDetail({ id: PARENT, createdAt: at(1), updatedAt: at(9) });
  const other = taskDetail({ id: "other", createdAt: at(2), updatedAt: at(2) });
  const { chats, agents } = nestAgents([
    // The order they arrive in says nothing: the newest was started last.
    agent("third", 2, { createdAt: at(5) }),
    parent,
    agent("first", 0, { createdAt: at(3) }),
    other,
    agent("second", 1, { createdAt: at(4) }),
  ]);
  expect(chats.map((task) => task.id)).toEqual([PARENT, "other"]);
  expect([...agents.keys()]).toEqual([PARENT]);
  expect(agents.get(PARENT)!.map((task) => task.id)).toEqual(["first", "second", "third"]);
  // The list groups and sorts only the chats, so a sub-agent never counts as one of them.
  expect(sidebarChats(chats, []).other.map((task) => task.id)).toEqual([PARENT, "other"]);
});

it("keeps a sub-agent findable as a chat while the one that started it is not loaded", () => {
  const orphan = agent("orphan", 3, { createdAt: at(2) });
  const { chats, agents } = nestAgents([orphan]);
  expect(chats).toEqual([orphan]);
  expect(agents.size).toBe(0);
});

it("orders sub-agents started at the same moment by their number, and lists each once", () => {
  const parent = taskDetail({ id: PARENT });
  const stale = agent("b", 1, { createdAt: at(3), updatedAt: at(3), status: "running" });
  const fresh = { ...stale, updatedAt: at(4), status: "completed" as const };
  const { agents } = nestAgents([parent, stale, agent("a", 0, { createdAt: at(3) }), fresh]);
  expect(agents.get(PARENT)).toEqual([expect.objectContaining({ id: "a" }), fresh]);
});

it("puts a sub-agent's own sub-agents under the chat at the top", () => {
  const CHILD = "22222222-2222-4222-8222-222222222222";
  const parent = taskDetail({ id: PARENT });
  const child = agent(CHILD, 0, { createdAt: at(2) });
  const grandchild = taskDetail({
    id: "grandchild",
    createdAt: at(3),
    agent: { parentId: CHILD, name: "grandchild", ordinal: 0 },
  });
  const { chats, agents } = nestAgents([grandchild, child, parent]);
  expect(chats).toEqual([parent]);
  expect(agents.get(PARENT)!.map((task) => task.id)).toEqual([CHILD, "grandchild"]);
});

it("never counts a sub-agent's result as news, even one marked unread before", () => {
  const seen = { since: at(1), seen: {} };
  const done = agent("done", 0, { status: "completed", finishedAt: at(5) });
  // It reported to its chat, which is where the news is.
  expect(chatState(done, seen, false)).toBe("done");
  expect(chatState({ ...done, status: "failed" }, seen, false)).toBe("failed");
  expect(chatState(done, { since: at(1), seen: { done: "unread" } }, false)).toBe("done");
  // What it is doing, and that it needs an answer, show as on any chat.
  expect(chatState({ ...done, status: "running", finishedAt: null }, seen, false)).toBe("working");
  expect(chatState({ ...done, status: "awaiting_input" }, seen, false)).toBe("needs-you");
});

it("speaks for folded sub-agents with the most pressing state among them and their chat", () => {
  expect(foldedState("done", ["done", "working", "queued"])).toBe("working");
  expect(foldedState("working", ["failed", "needs-you"])).toBe("needs-you");
  expect(foldedState("new-result", ["working"])).toBe("new-result");
  // With nothing pressing anywhere, the chat keeps its own state.
  expect(foldedState("cancelled", ["done"])).toBe("cancelled");
  expect(foldedState("done", [])).toBe("done");
  expect(agentsFoldKey("abc")).toBe("chat:abc");
});
