import { expect, it, vi } from "vitest";
import { content } from "../src/pipeline/drafts";
import { ScriptedModel } from "../src/testing";
import { runConversation } from "../src/agent/loop";
import { readErrors } from "../src/ports/repository";
import {
  sha,
  revision,
  work,
  changing,
  fixture,
  open,
  beside,
  explorer,
} from "./repository-fixture";

it("says that a turn can open no more repositories instead of denying that one is there", async () => {
  const { general, access, events } = explorer();
  const repo = await open(general);
  await repo.run("search_repositories", { query: "team" });
  // People see the names it found. A description that may hold a credential is left out.
  expect(events.at(-1)).toMatchObject({
    detail: { query: "team" },
    output: expect.stringMatching(/^github\/team\/app0\ngithub\/team\/app1 · app\n/) as string,
  });
  const read = (i: number) =>
    repo.run("read_file", { repository: "github/team/app" + i, path: "index.ts" });
  for (let i = 0; i < 5; i++) expect((await read(i)).isError).toBe(false);
  expect(await read(5)).toMatchObject({
    isError: true,
    content: expect.stringMatching(
      /^This turn has opened 5 repositories, the most it can\./,
    ) as string,
  });
  expect((await read(6)).content).toContain("No repository has that name here.");
  expect((await read(0)).isError).toBe(false);
  expect(access).toHaveBeenCalledTimes(5);
});

it("discovers repositories lazily and keeps exact source pointers out of general chat history", async () => {
  const { general, access, authorize, search } = explorer();
  const chunks = vi.fn(async () => {});
  const model = new ScriptedModel(() => [
    [{ tool: "search_repositories", input: { query: "team" } }],
    ["github/team/app0", "github/team/app1"].map((repository) => ({
      tool: "read_file",
      input: { repository, path: "index.ts", startLine: 1, endLine: 1 },
    })),
    [{ tool: "propose_repository", input: { repository: "github/team/app0" } }],
    [
      {
        text: "Both use 42.\nAF_SOURCES: github/team/app1//index.ts:1 github/team/app0//index.ts:1",
      },
    ],
  ]);
  const answer = await runConversation({
    ...general,
    prompt: "Change app0",
    model: model.languageModel("chat"),
    onText: chunks,
  });
  expect(model.requests[0]?.tools.map((t) => t.name).sort()).toEqual([
    "ask_for_repository",
    "list_files",
    "propose_repository",
    "read_file",
    "read_instructions",
    "search_code",
    "search_files",
    "search_repositories",
  ]);
  expect(search).toHaveBeenCalledWith("team", 0);
  expect(JSON.stringify(model.requests[1]?.messages)).not.toContain("neverexpose");
  expect(access).toHaveBeenCalledTimes(2);
  expect(authorize).toHaveBeenCalled();
  expect(chunks).not.toHaveBeenCalled();
  expect(answer).toMatchObject({
    text: "Both use 42.",
    workIn: { provider: "github", slug: "team/app0", sha },
    continueRequest: "Change app0",
    citations: [
      { discovery: { slug: "team/app1", sha, readOnly: true } },
      { discovery: { slug: "team/app0", sha } },
    ],
  });
  expect(answer.messages).toEqual([
    { role: "user", content: "Change app0" },
    { role: "assistant", content: "Both use 42." },
  ]);
  expect(answer.revision).toBeUndefined();
});

it.each([true, false])(
  "starts in the proposed repository instead of asking when it can be attached: %s",
  async (attached) => {
    const { general } = explorer();
    const selectTarget = vi.fn(async () => attached);
    const model = new ScriptedModel(() => [
      [{ tool: "search_repositories", input: { query: "app0" } }],
      [{ tool: "propose_repository", input: { repository: "github/team/app0" } }],
      [{ text: "Confirm app0 to continue." }],
    ]);
    const answer = await runConversation({
      ...general,
      model: model.languageModel("chat"),
      prompt: "Change app0",
      selectTarget,
    });
    expect(selectTarget).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ provider: "github", slug: "team/app0", sha }),
    );
    expect(model.requests).toHaveLength(attached ? 2 : 3);
    expect(answer.text).toBe(attached ? "" : "Confirm app0 to continue.");
  },
);

it.each(["steered", "steered late", "conflicting"])(
  "drops the continuation when a choice is %s",
  async (scenario) => {
    const { general } = explorer();
    const model = new ScriptedModel(() => [
      [{ tool: "search_repositories", input: { query: "" } }],
      (scenario === "conflicting" ? [0, 2] : [0]).map((id) => ({
        tool: "propose_repository",
        input: { repository: "github/team/app" + id },
      })),
      [{ text: "Please choose a repository." }],
    ]);
    // The service refuses to attach while a newer message is waiting.
    const selectTarget = vi.fn(async () => scenario !== "steered late");
    const answer = await runConversation({
      ...general,
      model: model.languageModel("chat"),
      prompt: "Change app0",
      selectTarget,
      takeSteering: async () =>
        (scenario === "steered" && model.requests.length === 1) ||
        (scenario === "steered late" && model.requests.length === 2)
          ? { text: "Actually, use app2." }
          : undefined,
    });
    expect(selectTarget).toHaveBeenCalledTimes(scenario === "steered late" ? 1 : 0);
    expect(answer.text).toBe("Please choose a repository.");
    expect(answer).not.toHaveProperty("workIn");
    expect(answer).not.toHaveProperty("continueRequest");
    expect(answer).toHaveProperty("chooseRepository", true);
  },
);

it.each([true, false])(
  "lets the requester choose a repository only when the agent asks for one: %s",
  async (asks) => {
    const { general } = explorer();
    const model = new ScriptedModel(() => [
      ...(asks ? [[{ tool: "ask_for_repository", input: {} }]] : []),
      [{ text: "Done." }],
    ]);
    const answer = await runConversation({ ...general, model: model.languageModel("chat") });
    expect(answer.text).toBe("Done.");
    expect("chooseRepository" in answer).toBe(asks);
    expect(answer).not.toHaveProperty("workIn");
  },
);

it("limits exploration to returned handles, safe files and a bounded number of projects", async () => {
  const { general, search, access } = explorer();
  const repo = await open(general);
  const target = { repository: "github/team/app0" };
  expect((await repo.run("list_files", target)).isError).toBe(true);
  expect((await repo.run("search_repositories", { query: "ghp_1234567890abc" })).isError).toBe(
    true,
  );
  expect(search).not.toHaveBeenCalled();
  const page = await repo.run("search_repositories", { query: "", offset: 20 });
  expect(JSON.parse(page.content)).toMatchObject({ more: true, nextOffset: 40 });
  expect(access).not.toHaveBeenCalled();
  expect((await repo.run("propose_repository", { repository: "github/team/app1" })).isError).toBe(
    true,
  );
  expect((await repo.run("read_file", { ...target, path: ".env" })).isError).toBe(true);
  expect(
    (await repo.run("search_code", { ...target, path: "index.ts", query: "answer" })).content,
  ).toContain("42");
  for (let i = 1; i < 5; i++)
    expect((await repo.run("list_files", { repository: "github/team/app" + i })).content).toContain(
      "index.ts",
    );
  expect((await repo.run("list_files", { repository: "github/team/app5" })).isError).toBe(true);
  expect(access).toHaveBeenCalledTimes(5);
  for (let i = 0; i < 4; i++) await repo.run("search_repositories", { query: "" });
  expect((await repo.run("search_repositories", { query: "" })).isError).toBe(true);
});

it("allows a normal streamed answer without listing repositories and hides selection when disabled", async () => {
  const { general, access, search } = explorer();
  const chunks = vi.fn(async () => {});
  const model = new ScriptedModel(() => [[{ text: "Four." }]]);
  await runConversation({
    ...general,
    canSelectTarget: false,
    onText: chunks,
    model: model.languageModel("chat"),
    prompt: "What is two plus two?",
  });
  expect(model.requests[0]?.tools.some((t) => t.name === "propose_repository")).toBe(false);
  expect(chunks).toHaveBeenCalledWith("Four.");
  expect(access).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
});

it("takes the end of a name for one of the chat's own repositories, as for one it found", async () => {
  const { input } = fixture();
  const { general, access } = explorer();
  const shared = fixture({ "index.ts": "export const shared = 1;" });
  const repo = await open({
    ...beside(input, { name: "DEV/shared-ui", repository: shared.input.repository! }),
    discovery: general.discovery,
  });
  const read = (repository: string, path: string) => repo.run("read_file", { repository, path });
  expect((await read("shared-ui", "index.ts")).content).toContain("export const shared = 1;");
  expect((await read("DEV/shared-ui", "shared-ui/index.ts")).isError).toBe(false);
  expect((await read("app", "src/a.ts")).isError).toBe(false);
  await repo.run("search_repositories", { query: "team" });
  expect((await read("app0", "index.ts")).content).toContain("const answer = 42;");
  // Its own were open already, at the commits of this chat.
  expect(access).toHaveBeenCalledTimes(1);
});

it("keeps discovery out of setup, review fixes and publication previews", async () => {
  const { input } = fixture();
  const { general } = explorer();
  for (const scope of [
    { setupEnvironment: "DEV/app" },
    { reviewEvidence: "Review" },
    { publicationRevision: crypto.randomUUID() },
  ]) {
    const repo = await open({ ...input, discovery: general.discovery, ...scope });
    expect(repo.discovery).toBeUndefined();
  }
});

it("keeps additional reads separate from a working draft and its edit tools", async () => {
  const { input } = fixture();
  const { general, access } = explorer();
  const model = new ScriptedModel(() => [
    [{ tool: "search_repositories", input: { query: "team" } }],
    [{ tool: "read_file", input: { repository: "github/team/app0", path: "index.ts" } }],
    [{ text: "It exports 42.\nAF_SOURCES: github/team/app0//index.ts:1" }],
  ]);
  const current = content(revision, crypto.randomUUID(), [
    { path: "index.ts", mode: "100644", before: null, after: "draft only\n" },
  ]);
  const result = await runConversation({
    ...general,
    repository: input.repository,
    intent: "edit",
    ...changing,
    drafts: work({ current }),
    model: model.languageModel("chat"),
  });
  const names = model.requests[0]!.tools.map((t) => t.name);
  expect(names).toContain("edit_files");
  expect(names).toContain("read_diff");
  expect(names).not.toContain("propose_repository");
  expect(new Set(names).size).toBe(names.length);
  expect(access).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(model.requests.at(-1)!.messages.at(-1))).toContain("const answer = 42");
  expect(result.citations[0]?.discovery?.slug).toBe("team/app0");
  expect(result.citations[0]).not.toHaveProperty("draftRevision");
});

it("holds an exploratory answer until authorization is rechecked after inference", async () => {
  const { general, authorize } = explorer();
  const model = new ScriptedModel(() => [
    [{ tool: "search_repositories", input: { query: "" } }],
    [{ tool: "read_file", input: { repository: "github/team/app0", path: "index.ts" } }],
    [{ text: "No longer accessible." }],
  ]);
  authorize.mockImplementation(async () => {
    if (model.requests.length === 3) throw new Error("Revoked");
  });
  const onText = vi.fn(async () => {});
  await expect(
    runConversation({ ...general, onText, model: model.languageModel("chat") }),
  ).rejects.toThrow(readErrors.unavailable);
  expect(onText).not.toHaveBeenCalled();
});

it("shows what it says while it explores only after checking access to what it read", async () => {
  const says = "App0 exports the answer, so I am looking at who uses it.";
  const explore = async (revoked: boolean) => {
    const { general, authorize } = explorer();
    const notes: string[] = [];
    const model = new ScriptedModel(() => [
      [{ tool: "search_repositories", input: { query: "" } }],
      [{ tool: "read_file", input: { repository: "github/team/app0", path: "index.ts" } }],
      [{ text: says }, { tool: "search_repositories", input: { query: "app1" } }],
      [{ text: "Nothing does." }],
    ]);
    authorize.mockImplementation(async () => {
      if (revoked && model.requests.length === 3) throw new Error("Revoked");
    });
    const onNote = async (note: string) => void notes.push(note);
    const turn = runConversation({ ...general, onNote, model: model.languageModel("chat") });
    return { answer: await turn.then(({ text }) => text, String), notes };
  };
  expect(await explore(false)).toEqual({ answer: "Nothing does.", notes: [says] });
  const lost = await explore(true);
  expect(lost.answer).toContain(readErrors.unavailable);
  expect(lost.notes).toEqual([]);
});
