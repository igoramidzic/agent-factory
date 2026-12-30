import type { ExecutionReceipt } from "../src/ports/execution";
import type { SubagentInfo } from "../src/agent/subagents";
import { citedAnswer } from "../src/agent/citations";
import { describe, expect, it, vi } from "vitest";
import { content, draftDiff } from "../src/pipeline/drafts";
import { checking, ScriptedModel } from "../src/testing";
import { runConversation, type ConversationOptions } from "../src/agent/loop";
import { readErrors, readLimits } from "../src/ports/repository";
import {
  sha,
  revision,
  work,
  changing,
  fixture,
  open,
  secondSha,
  contextSource,
  beside,
  publishCheck,
} from "./repository-fixture";

it("reads, cites and offers work in all repositories of a chat by their folders", async () => {
  const { input, events } = fixture();
  const second = contextSource();
  const model = new ScriptedModel(() => [
    [
      { tool: "read_file", input: { path: "app/src/a.ts", startLine: 1, endLine: 1 } },
      { tool: "read_file", input: { path: "shared/src/a.ts", startLine: 2, endLine: 2 } },
      { tool: "search_code", input: { path: "", query: "secondary" } },
    ],
    [
      {
        text: "See app/src/a.ts:1, shared/src/a.ts:2 and only.ts:1. Reject src/a.ts:1, app/src/a.ts:2 and DEV/shared//src/a.ts:2.",
      },
    ],
  ]);
  const current = content(revision, crypto.randomUUID(), [
    { path: "src/a.ts", mode: "100644", before: "first\nsecond\nthird\n", after: "draft line\n" },
  ]);
  const onRevision = vi.fn(async () => {});
  const result = await runConversation({
    ...beside({ ...input, drafts: work({ current }) }, second.source),
    onRevision,
    intent: "edit",
    execution: changing.execution,
    model: model.languageModel("chat"),
  });
  const [{ tools, system, messages }] = model.requests as [(typeof model.requests)[0]];
  const names = tools.map((t) => t.name);
  expect(names).toEqual(expect.arrayContaining(["edit_files", "run_command"]));
  expect(new Set(names).size).toBe(names.length);
  expect(system).toContain("Every path starts with the folder of its repository");
  // They are told of in the order of their names, whichever the chat is recorded in.
  expect(JSON.stringify(messages)).toMatch(/folder.{5}app.*draft.{6}src\/a\.ts.*folder.{5}shared/);
  expect(onRevision).toHaveBeenCalledTimes(1);
  expect(onRevision).toHaveBeenCalledWith(revision);
  expect(second.authorize).toHaveBeenCalled();
  expect(result.revision).toEqual(revision);
  const request = JSON.stringify(model.requests.at(-1)?.messages);
  expect(request).toContain("draft line");
  expect(request).toContain("secondary second");
  // One search went through both of them.
  expect(request).toContain("shared/only.ts:1 also secondary");
  const cited = (folder: string, path: string, line: number, hash: string) => ({
    path,
    startLine: line,
    endLine: line,
    sha: hash,
    repository: "DEV/" + folder,
    folder,
  });
  expect(result.citations).toEqual([
    { ...cited("app", "src/a.ts", 1, sha), draftRevision: current.id },
    cited("shared", "src/a.ts", 2, secondSha),
    cited("shared", "only.ts", 1, secondSha),
  ]);
  expect(result.text).toContain("shared/only.ts:1");
  expect(JSON.stringify(result.messages)).not.toMatch(/secondary second|draft line/);
  const starts = events.filter((e) => e.phase === "started");
  expect(new Set(starts.map((e) => e.toolCallId)).size).toBe(starts.length);
  expect(starts.map((e) => e.summary)).toContain("Read shared/src/a.ts");
});

it("bounds and validates the full repository selection before exposing model tools", async () => {
  const { input } = fixture();
  const { source } = contextSource();
  const sources = Array.from({ length: 5 }, (_, i) => ({ ...source, name: "DEV/shared" + i }));
  for (const others of [
    [source, source],
    sources,
    [{ ...source, name: "DEV//shared" }],
    [{ ...source, name: "glpat-invalid" }],
  ])
    await expect(open(beside(input, ...others))).rejects.toThrow(readErrors.unavailable);
  const four = sources.slice(0, 4);
  await expect(open({ ...beside(input, ...four), repository: undefined })).rejects.toThrow(
    readErrors.unavailable,
  );
  const repo = await open(beside(input, ...four));
  expect(repo.places.map(({ folder }) => folder)).toEqual([
    "app",
    ...four.map(({ name }) => name.slice(4)),
  ]);
  // The folder they share, by whatever it is called, holds them and nothing else.
  for (const path of ["", ".", "./"])
    expect((await repo.run("list_files", { path })).content.split("\n")).toEqual([
      "app/",
      "shared0/",
      "shared1/",
      "shared2/",
      "shared3/",
    ]);
  const found = await repo.run("search_files", { path: "", query: "a.ts" });
  expect(found.content).toContain("app/src/a.ts");
  expect(found.content).toContain("shared3/src/a.ts");
  expect((await repo.run("list_files", { path: "shared1/src" })).content).toBe("shared1/src/a.ts");
  // One budget for all of them, however many there are.
  for (let i = 5; i < readLimits.discoveries; i++) {
    const search = await (i % 2
      ? repo.run("list_files", { path: "app" })
      : repo.run("search_files", { path: "shared2", query: "src" }));
    expect(search.isError).toBe(false);
  }
  expect((await repo.run("list_files", { path: "shared0" })).content).toBe(readErrors.discovery);
  expect((await repo.run("read_file", { path: "shared3/only.ts" })).content).toContain(
    "also secondary",
  );
  for (const path of ["only.ts", "shared4/only.ts", "../app/src/a.ts"])
    expect(await repo.run("read_file", { path })).toMatchObject({
      isError: true,
      content: expect.stringContaining("app, shared0, shared1, shared2, shared3.") as string,
    });
  for (let i = 0; i < readLimits.calls; i++)
    await repo.run("resolve_revision", { folder: "shared1" });
  expect(repo.exhausted()).toBe(true);
  expect((await repo.run("read_file", { path: "shared1/only.ts" })).content).toBe(readErrors.limit);
});

it("looks up revisions and changes in the repository a folder names", async () => {
  const { input } = fixture();
  const { source } = contextSource();
  const draft = (path: string, after: string, hash = sha) => {
    const current = content({ ...revision, sha: hash }, crypto.randomUUID(), [
      { path, mode: "100644", before: null, after },
    ]);
    return work({ current, diff: async () => draftDiff(current.files) });
  };
  const repo = await open(
    beside(
      { ...input, drafts: draft("one.ts", "1\n") },
      { ...source, drafts: draft("two.ts", "2\n", secondSha) },
    ),
  );
  const pinned = await repo.run("resolve_revision", { folder: "shared" });
  expect(JSON.parse(pinned.content)).toMatchObject({ sha: secondSha });
  const diff = async (path: string | null) =>
    (await repo.run("read_diff", { turn: null, path, offset: 0 })).content;
  expect(await diff(null)).toMatch(/added {2}app\/one\.ts[^]*added {2}shared\/two\.ts/);
  for (const path of ["shared", "shared/two.ts"]) {
    expect(await diff(path)).toContain("shared/two.ts");
    expect(await diff(path)).not.toContain("one.ts");
  }
  expect(await diff("two.ts")).toBe("No changes here.");
});

it("withholds mixed-source responses after access loss and hides provider error details", async () => {
  const { input } = fixture();
  const secondary = contextSource();
  const onText = vi.fn(async () => {});
  const models = new ScriptedModel(() => {
    secondary.authorize.mockRejectedValue(new Error("private provider response"));
    return [[{ text: "Withdrawn answer" }]];
  });
  const options = {
    ...beside(input, secondary.source),
    model: models.languageModel("chat"),
    onText,
  };
  await expect(runConversation(options)).rejects.toThrow(readErrors.unavailable);
  expect(onText).not.toHaveBeenCalled();
  expect(models.requests).toHaveLength(1);
  await expect(runConversation(options)).rejects.toThrow(readErrors.unavailable);
  secondary.source.repository.open = async () => {
    throw Error("private provider response");
  };
  await expect(runConversation(options)).rejects.toThrow(readErrors.unavailable);
  expect(models.requests).toHaveLength(1);
  expect(JSON.stringify(models.requests)).not.toContain("private provider response");
});

it("requires the name of a repository that the chat does not hold in a citation", () => {
  const reference = { path: "only.ts", sha, repository: "DEV/shared", startLine: 1, endLine: 1 };
  for (const text of ["only.ts:1", "shared//only.ts:1", "DEV/other//only.ts:1"])
    expect(citedAnswer(text, [reference]).citations).toEqual([]);
  expect(citedAnswer("No inline source.", [reference])).toEqual({
    text: "No inline source.",
    citations: [reference],
  });
});

it("keeps what it cited when the chat gets more repositories, and when it loses them", async () => {
  const { input } = fixture();
  const { source } = contextSource();
  const answers = (path: string) =>
    new ScriptedModel(() => [
      [{ tool: "read_file", input: { path } }],
      [{ text: `See ${path}:1.` }],
    ]).languageModel("chat");
  const reference = { path: "src/a.ts", startLine: 1, endLine: 1, sha };
  const both = { ...reference, repository: "DEV/app", folder: "app" };
  const follow = async (options: ConversationOptions) => {
    const model = new ScriptedModel(() => [[{ text: "Yes." }]]);
    const { messages } = await runConversation({ ...options, model: model.languageModel("chat") });
    return { cited: (messages.at(-1) as unknown as { citations: unknown }).citations, model };
  };

  const alone = await runConversation({ ...input, model: answers("src/a.ts") });
  expect(alone.citations).toEqual([reference]);
  const joined = await follow({ ...beside(input, source), history: alone.messages });
  expect(joined.cited).toContainEqual(both);
  expect(JSON.stringify(joined.model.requests)).not.toContain("Revision changed");

  const several = await runConversation({
    ...beside(input, source),
    model: answers("shared/only.ts"),
    history: alone.messages,
  });
  const left = await follow({ ...input, repositoryName: "DEV/app", history: several.messages });
  // Of the repository that is gone nothing is left, and it is never taken for the other one's.
  expect(left.cited).toContainEqual(reference);
  expect(JSON.stringify(left.cited)).not.toMatch(/shared|folder/);
  expect(JSON.stringify(left.model.requests)).not.toContain("also secondary");
});

describe("work in a chat with several repositories", () => {
  const replace = (path: string) => ({ action: "replace", path, old_text: "1", new_text: "2" });
  const batch = (...paths: string[]) => ({
    tool: "edit_files",
    input: { edits: paths.map(replace) },
  });
  const command = (cwd: string, tool = "run_command") => ({
    tool,
    input: { command: "npm test", cwd, timeoutSeconds: 60 },
  });
  const libSha = "e".repeat(40);
  function chat(steps: object[][], more: Partial<ConversationOptions> = {}, verdict = "EDIT") {
    const model = checking(verdict, [...steps, [{ text: "Done." }]] as never);
    const { input } = fixture({ "x.ts": "1" });
    const lib = fixture({ "x.ts": "1" }).input.repository!;
    const at = { ...revision, sha: libSha };
    const repository = { ...lib, open: async () => ({ ...(await lib.open()), revision: at }) };
    const drafts = work({ current: draft(at, "lib") });
    return {
      model,
      input: {
        ...beside({ ...input, drafts: work() }, { name: "DEV/lib", repository, drafts }),
        prompt: "Change both",
        intent: "edit" as const,
        execution: changing.execution,
        model: model.languageModel("chat"),
        ...more,
      },
    };
  }
  const draft = (base: typeof revision, name: string) =>
    content(base, crypto.randomUUID(), [
      { path: name + "-new.ts", mode: "100644", before: null, after: "new\n" },
    ]);

  it("keeps an edit with the repository of its folder", async () => {
    const { input } = chat([[batch("lib/x.ts")]]);
    const { pending } = await runConversation(input);
    const [, lib] = input.places!;
    expect(pending).toMatchObject({
      place: { repository: "DEV/lib", folder: "lib" },
      revision: { sha: libSha },
      draftRevision: lib!.drafts!.current!.id,
      edit: { edits: [{ path: "x.ts" }] },
      proposal: { files: [{ path: "lib-new.ts" }, { path: "x.ts", after: "2" }] },
    });
  });

  it.each([
    [
      ["app/x.ts", "lib/x.ts"],
      "One batch changes one repository. Send the files in app and in lib apart.",
    ],
    [["x.ts"], '\\"x.ts\\" is in no repository of this chat.'],
    [["app/y.ts"], "app/y.ts does not exist."],
  ])("refuses a batch for %j", async (paths, reason) => {
    const { input, model } = chat([[batch(...paths)]]);
    expect((await runConversation(input)).pending).toBeUndefined();
    expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain(reason);
  });

  it("holds back edits only where an earlier one was interrupted", async () => {
    const interrupted = (path: string) => {
      const { input, model } = chat([[batch(path)]]);
      input.places![1]!.drafts = work({ recovery: true, editable: false });
      return { input, model };
    };
    const there = interrupted("lib/x.ts");
    expect((await runConversation(there.input)).pending).toBeUndefined();
    const said = JSON.stringify(there.model.requests);
    expect(said).toContain("An earlier edit in lib was interrupted.");
    expect(said).toContain('\\"interruptedEdit\\":true');
    expect((await runConversation(interrupted("app/x.ts").input)).pending).toBeDefined();
  });

  it("combines what sub-agents changed but where an earlier edit was interrupted", async () => {
    const combine = { tool: "combine_changes", input: { names: ["one"] } };
    const combined = async (...repositories: string[]) => {
      const agent = { taskId: crypto.randomUUID(), name: "one", ordinal: 0, status: "done" };
      const files = [{ path: "new.ts", before: null, after: "new\n", mode: "100644" as const }];
      const { input, model } = chat([[combine]], {
        subagents: {
          agents: [agent as SubagentInfo],
          max: 4,
          models: [],
          start: vi.fn(),
          message: vi.fn(),
          changes: async () => ({
            repositories: repositories.map((repository) => ({ repository, files })),
            granted: true,
          }),
        },
      });
      input.places![0]!.drafts = work({ recovery: true, editable: false });
      const { pending } = await runConversation(input);
      return { pending, said: JSON.stringify(model.requests.at(-1)!.messages) };
    };
    // The other repository is still served, and then what waits is named.
    const both = await combined("DEV/app", "DEV/lib");
    expect(both.pending).toMatchObject({ place: { repository: "DEV/lib" } });
    const { pending, said } = await combined("DEV/app");
    expect(pending).toBeUndefined();
    expect(said).toContain("The changes in app wait: an earlier edit there was interrupted.");
  });

  it("runs commands where they say, over the drafts of all repositories", async () => {
    const started = async (cwd: string) => {
      const { input } = chat([[command(cwd)]]);
      const { pending } = await runConversation(input);
      return { pending, input };
    };
    const { pending, input } = await started("lib/src");
    const { id, digest } = input.places![1]!.drafts!.current!;
    const repositories = [
      { id: "DEV/app", folder: "app" },
      { id: "DEV/lib", folder: "lib", draft: { id, digest } },
    ];
    expect(pending).toMatchObject({
      operation: { cwd: "lib/src" },
      place: { repository: "DEV/lib", folder: "lib", repositories },
      revision: { sha: libSha },
      draftRevision: id,
    });
    // The folder they share belongs to none of them.
    expect((await started(".")).pending).toMatchObject({
      place: { repository: "DEV/app", folder: "" },
      revision: { sha },
    });
    expect((await started("src")).pending).toBeUndefined();
  });

  it("offers to compare a failed check only while the drafts it failed with are the same", async () => {
    const { input } = chat([]);
    const { id, digest } = input.places![1]!.drafts!.current!;
    const failed = (drafted: string): ExecutionReceipt => ({
      toolCallId: "first",
      turn: 1,
      completedAt: 1,
      revision,
      digest: undefined,
      operation: { command: "npm test", cwd: "app", timeoutSeconds: 60 },
      place: {
        repository: "DEV/app",
        folder: "app",
        repositories: [
          { id: "DEV/app", folder: "app" },
          { id: "DEV/lib", folder: "lib", draft: { id: drafted, digest } },
        ],
      },
      result: { exitCode: 1, stdout: "", stderr: "", durationMs: 1, truncated: false } as never,
    });
    const compares = async (drafted: string) => {
      const { input: again, model } = chat([], {
        places: input.places!,
        repository: input.repository!,
        execution: { turn: 1, enabled: true, receipts: [failed(drafted)] },
      });
      await runConversation(again);
      return model.requests[0]!.tools.some(({ name }) => name === "compare_base");
    };
    expect(await compares(id)).toBe(true);
    expect(await compares(crypto.randomUUID())).toBe(false);
  });

  const offer = (repository: string) => ({
    tool: "offer_publication",
    input: { repository, message: "Add a helper", title: "Add a helper", body: "Adds it." },
  });
  it("publishes each repository by itself, as far as the user asked for it", async () => {
    const standing = vi.fn(async () => ["Change both", "Open an MR for lib"]);
    const { input, model } = chat(
      [[offer("lib")]],
      { pushes: "asked", standingMessages: standing },
      "PUBLISH",
    );
    const lib = input.places![1]!;
    expect(await runConversation(input)).toMatchObject({
      publishing: {
        offer: { revision: lib.drafts!.current!.id },
        place: { repository: "DEV/lib", folder: "lib" },
      },
    });
    expect(standing).toHaveBeenCalledWith("DEV/lib");
    const check = publishCheck(model)!;
    expect(check.system).toContain('only about the one called "DEV/lib"');
    expect(model.requests[0]!.system).toContain("Each repository gets a request of its own");
  });

  it("counts a pressed button only for the repository it was about", async () => {
    // The chat is recorded in app, whose button it was.
    const granted = chat([[offer("lib")]], { pushes: "granted" }, "DENY");
    const answer = await runConversation(granted.input);
    expect(answer.publishing).toBeUndefined();
    expect(answer).toMatchObject({
      publicationOffer: { revision: granted.input.places![1]!.drafts!.current!.id },
    });
    const nothing = chat([[offer("app")]], { pushes: "granted" }, "DENY");
    await runConversation(nothing.input);
    expect(JSON.stringify(nothing.model.requests.at(-1)!.messages)).toContain(
      "There is no change to publish in app yet.",
    );
  });

  it("offers no publication where the user cannot push, and works there all the same", async () => {
    const { input, model } = chat([[batch("lib/x.ts")]]);
    Object.assign(input.places![1]!.drafts!, { readOnly: true, publishable: false });
    expect((await runConversation(input)).pending).toBeDefined();
    const [{ system, tools }] = model.requests as [(typeof model.requests)[0]];
    expect(system).toContain("the user cannot push. Do the work there all the same");
    const publish = tools.find(({ name }) => name === "offer_publication");
    expect(publish).toBeDefined();
    Object.assign(input.places![0]!.drafts!, { readOnly: true, publishable: false });
    const none = chat([], { places: input.places!, repository: input.repository! });
    await runConversation(none.input);
    expect(none.model.requests[0]!.system).toContain("no push access to any of these repositories");
  });

  it("goes on after an edit with the paths it was asked for by", async () => {
    const edit = { edits: [{ action: "rename", path: "x.ts", old_text: null, new_text: "y.ts" }] };
    const receipt = {
      toolCallId: "first",
      turn: 1,
      completedAt: 1,
      revision,
      operation: { command: "Edit files", cwd: ".", timeoutSeconds: 90 },
      result: { exitCode: 0, stdout: "", stderr: "", durationMs: 1, truncated: false },
      edit,
    } as never as ExecutionReceipt;
    const asked = async (more: Partial<ExecutionReceipt>) => {
      const { input, model } = chat([], {
        execution: { turn: 1, enabled: true, receipts: [{ ...receipt, ...more }] },
      });
      await runConversation(input);
      return JSON.stringify(model.requests[0]!.messages);
    };
    const place = { repository: "DEV/lib", folder: "lib" };
    expect(await asked({ place })).toContain(
      '"path":"lib/x.ts","old_text":null,"new_text":"lib/y.ts"',
    );
    // One from before the chat had several says only which repository it was.
    expect(await asked({ repository: "DEV/app" })).toContain('"path":"app/x.ts"');
  });
});

it("finds a cited file also under the full name of its repository", async () => {
  const { input } = fixture();
  const { source } = contextSource("OTHER/DEV/lib");
  const reads = [{ path: "app/src/a.ts" }, { path: "lib/only.ts" }];
  const model = new ScriptedModel(() => [
    reads.map((input) => ({ tool: "read_file", input })),
    [{ text: "Both.\nAF_SOURCES: `DEV/app//src/a.ts:1` OTHER/DEV/lib//only.ts:1" }],
  ]);
  const answer = await runConversation({
    ...beside(input, source),
    model: model.languageModel("chat"),
  });
  expect(answer.citations).toMatchObject([
    { repository: "DEV/app", folder: "app", path: "src/a.ts", startLine: 1, sha },
    { repository: "OTHER/DEV/lib", folder: "lib", path: "only.ts", startLine: 1, sha: secondSha },
  ]);
});
