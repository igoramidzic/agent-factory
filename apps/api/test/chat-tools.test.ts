import { initialState, StoreError, type Task } from "@af/core";
import type { PgStore } from "@af/db";
import { expect, it, vi } from "vitest";
import type { ChatLease } from "../src/chat-lease";
import { chatSkillWriter, chatSubagents } from "../src/chat-tools";

const state = { ...initialState(), baseSha: "a".repeat(40) };
const docs = { id: "docs", revision: { sha: "b".repeat(40) } };
const task = {
  id: "chat",
  repoId: "app",
  requesterId: "ada",
  options: { contextRepos: [docs] },
  state,
} as Task;
const agent = {
  ...task,
  options: {},
  id: "agent",
  status: "completed",
  agent: { parentId: "chat", name: "tests", ordinal: 1 },
} as Task;
const known = { taskId: "agent", name: "tests", ordinal: 1, status: "done" };

function tools(store: object) {
  const lease = {
    worker: "worker",
    kept: <T>(answer: Promise<T>) => answer,
  } as unknown as ChatLease;
  return { store: store as PgStore, task, state, lease };
}

it.each([
  ["it has none of that name", {}, "docs", { refused: "unknown" }],
  ["it still works", { status: "running" }, "tests", { refused: "working" }],
  [
    "it changed another repository",
    { repoId: "lib", drafts: { lib: ["a.ts"] } },
    "tests",
    { refused: "revision" },
  ],
  [
    "it started from another commit",
    { state: initialState(), drafts: { app: ["a.ts"] } },
    "tests",
    { refused: "revision" },
  ],
  ["its last edit broke off", { attempt: true }, "tests", { refused: "unfinished" }],
  ["it changed nothing", {}, "Tests", { repositories: [], granted: false }],
  [
    "it changed one of several repositories",
    { options: { contextRepos: [docs] }, drafts: { docs: ["b.md"] } },
    "tests",
    {
      repositories: [{ repository: "docs", files: [expect.objectContaining({ path: "b.md" })] }],
      granted: false,
    },
  ],
])("tells the main chat about a sub-agent's changes when %s", async (_, given, name, expected) => {
  const {
    attempt = false,
    drafts = {},
    ...fields
  } = given as Partial<Task> & { attempt?: boolean; drafts?: Record<string, string[]> };
  const listAgents = async () => [{ ...agent, ...fields }];
  const draftOf = (id: string) => ({
    attempt,
    repo: { id },
    draft: {
      files: (drafts[id] ?? []).map((path) => ({
        path,
        before: null,
        after: "New\n",
        mode: "100644",
      })),
    },
  });
  const workingDraft = async ({ repoId, options }: Task) => ({
    ...draftOf(repoId!),
    others: (options.contextRepos ?? []).map(({ id }) => draftOf(id)),
  });
  const limits = { max: 2, models: [], planning: false };
  const { changes } = await chatSubagents(tools({ listAgents, workingDraft }), limits);
  expect(await changes(name)).toEqual(expected);
});

it("describes sub-agents by their name and state, whatever the store refuses", async () => {
  const spawnAgent = vi
    .fn()
    .mockResolvedValueOnce({ agent: { ...agent, status: "queued", options: { effort: "low" } } })
    .mockResolvedValueOnce({ refused: "exists", existing: agent })
    .mockResolvedValueOnce({ refused: "active" })
    .mockResolvedValueOnce({ refused: "nested" });
  const messageAgent = vi
    .fn()
    .mockResolvedValueOnce({ agent: { ...agent, status: "running" }, started: true })
    .mockResolvedValueOnce({ refused: "stopping" });
  const store = { listAgents: async () => [agent], spawnAgent, messageAgent };
  const subagents = await chatSubagents(tools(store), {
    max: 2,
    models: ["light"],
    planning: false,
  });
  expect(subagents).toMatchObject({ agents: [known], max: 2, models: ["light"] });
  const request = { name: "tests", brief: "Test it", intent: "ask", edits: false } as const;
  expect(await subagents.start(request)).toEqual({
    started: { ...known, status: "waiting", effort: "low" },
  });
  expect(spawnAgent).toHaveBeenCalledWith("chat", "worker", { ...request, maxActive: 2 });
  expect(await subagents.start(request)).toEqual({ refused: "exists", existing: known });
  expect(await subagents.start(request)).toEqual({ refused: "active" });
  expect(await subagents.start(request)).toEqual({ refused: "unavailable" });
  expect(await subagents.message("tests", "More")).toEqual({
    sent: { ...known, status: "working" },
    started: true,
  });
  expect(await subagents.message("tests", "More")).toEqual({ refused: "stopping" });
});

it("sends nothing in plan mode to a sub-agent that can change files", async () => {
  const messageAgent = vi.fn().mockResolvedValue({ agent, started: true });
  const delegation = (intent: "ask" | "edit") => ({ options: { delegation: { intent } } });
  const listAgents = async () => [
    { ...agent, ...delegation("edit") },
    { ...agent, ...delegation("ask"), agent: { ...agent.agent!, name: "docs" } },
  ];
  const message = async (planning: boolean, name: string) => {
    const limits = { max: 2, models: [], planning };
    const subagents = await chatSubagents(tools({ listAgents, messageAgent }), limits);
    return subagents.message(name, "Go on");
  };
  expect(await message(true, "Tests")).toEqual({ refused: "planning" });
  expect(messageAgent).not.toHaveBeenCalled();
  expect(await message(true, "docs")).toMatchObject({ started: true });
  expect(await message(false, "tests")).toMatchObject({ started: true });
});

it("tells the skill writer that a skill is gone, and nothing else as that", async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new StoreError("not_found", "No such skill."))
    .mockRejectedValueOnce(new Error("no connection"));
  const writer = chatSkillWriter(tools({ skills: { read } }), { skills: [], draft: null });
  expect(await writer.read("gone")).toBeNull();
  expect(read).toHaveBeenCalledWith("ada", "gone");
  await expect(writer.read("other")).rejects.toThrow("no connection");
});
