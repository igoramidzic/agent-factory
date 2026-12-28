import { describe, expect, it, vi } from "vitest";
import { runConversation, type ConversationOptions } from "../src/agent/loop";
import { repositoryTools } from "../src/agent/repository";
import type { DiscoveryRepository, RepositoryToolActivity } from "../src/api-contract";
import { content } from "../src/pipeline/drafts";
import type {
  CodebaseIndex,
  RepositoryDescription,
  RepositoryLink,
} from "../src/ports/codebase-index";
import { RepositoryError, type RepositoryAccess } from "../src/ports/repository";
import { ScriptedModel } from "../src/testing";

const sha = "a".repeat(40);
const asOf = new Date("2026-12-20T02:00:00Z");
const access = (text: string): RepositoryAccess => ({
  open: async () => ({
    revision: { provider: "gitlab", ref: "main", sha },
    tree: async () => ({
      entries: [{ path: "src/Limits.java", id: "1".padStart(40, "0"), mode: "100644" }],
      truncated: false,
    }),
    blob: async () => Buffer.from(text),
  }),
  authorize: async () => {},
  resolve: async (ref) => ({ provider: "gitlab", ref, sha }),
});

const link = (repository: string, more: Partial<RepositoryLink> = {}): RepositoryLink => ({
  repository,
  role: "uses",
  kind: "endpoint",
  name: "/limits/check",
  detail: "POST",
  place: { path: "src/Client.java", line: 12 },
  files: 1,
  ...more,
});
const none = { count: 0, links: [] };
const limits: RepositoryDescription = {
  description: "",
  summary: "Checks payments against the limits of an account.",
  readme: "# Limits",
  topics: ["payments"],
  owners: ["@pay/limits"],
  languages: ["Java"],
  frameworks: ["Spring Boot"],
  owner: "limits-team",
  files: 41,
  branch: "main",
  sha,
  asOf,
  provides: [
    { kind: "endpoint", count: 14, links: [link("1", { role: "provides", detail: "POST" })] },
    {
      kind: "package",
      count: 1,
      links: [link("1", { kind: "package", name: "com.acme:limits", detail: "1.2.0" })],
    },
  ],
  uses: { count: 0, repositories: [] },
  usedBy: { count: 3, repositories: [{ repository: "2", count: 1, links: [link("2")] }] },
  outside: [],
};

/** A index of three repositories. The user has the second in their catalog. */
function setup(more: Partial<ConversationOptions> = {}) {
  const repositories: [string, DiscoveryRepository][] = [
    ["1", { provider: "gitlab", slug: "pay/limits", readOnly: false }],
    [
      "2",
      { provider: "gitlab", slug: "web/Shop", ref: { tla: "WEB", repo: "shop" }, readOnly: true },
    ],
    ["3", { provider: "gitlab", slug: "old/limits", readOnly: true }],
  ];
  const index = {
    repositories: vi.fn(async () => new Map(repositories)),
    search: vi.fn<CodebaseIndex["search"]>(async () => ({
      hits: [
        {
          repository: "1",
          about: limits.summary,
          languages: ["Java"],
          files: [{ path: "src/Limits.java", names: [{ name: "Limits", line: 3 }] }],
          asOf,
        },
        {
          repository: "2",
          about: "",
          languages: [],
          files: [{ path: "README.md", names: [] }],
          asOf: new Date("2026-12-18T02:00:00Z"),
        },
      ],
      more: 4,
      names: [{ kind: "endpoint", name: "/limits/check", provides: 1, uses: 2 }],
      unknown: ["ceiling"],
    })),
    describe: vi.fn<CodebaseIndex["describe"]>(async () => limits),
    names: vi.fn<CodebaseIndex["names"]>(async () => ({
      branch: "main",
      sha,
      asOf,
      provides: { count: 120, links: [link("1", { name: "/limits/{id}", files: 2 })] },
      uses: none,
    })),
    dependents: vi.fn<CodebaseIndex["dependents"]>(async () => ({
      branch: "main",
      sha,
      asOf,
      direct: { count: 1, repositories: [{ repository: "2", count: 1, links: [link("2")] }] },
      indirect: {
        count: 31,
        repositories: [
          {
            repository: "3",
            through: "2",
            link: link("3", { kind: "package", name: "com.acme:shop", detail: "4.0" }),
          },
        ],
      },
    })),
    references: vi.fn<CodebaseIndex["references"]>(async () => ({
      repositories: 3,
      provides: { count: 1, links: [link("1", { role: "provides", place: undefined, files: 0 })] },
      uses: { count: 2, links: [link("2"), link("3", { detail: "" })] },
      details: [
        { detail: "POST", count: 1 },
        { detail: "", count: 1 },
      ],
      declared: {
        count: 1,
        places: [
          { repository: "1", name: "LimitCheck", place: { path: "src/Limits.java", line: 9 } },
        ],
      },
      mentioned: { count: 1, repositories: [{ repository: "3", files: 3, path: "docs/api.md" }] },
      close: [],
    })),
  } satisfies CodebaseIndex;
  const opened = vi.fn((_: DiscoveryRepository) => access("class Limits {\n  check();\n}"));
  const events: RepositoryToolActivity[] = [];
  const input: ConversationOptions = {
    history: null,
    prompt: "Who checks limits?",
    model: new ScriptedModel(() => []).languageModel("chat"),
    onText: async () => {},
    signal: new AbortController().signal,
    onActivity: async (event) => {
      events.push(event);
    },
    intent: "ask",
    canSelectTarget: true,
    discovery: {
      search: async () => ({ repositories: [], more: false }),
      access: opened,
    },
    codebaseIndex: index,
    ...more,
  };
  return { index, input, opened, events };
}

async function open(input: ConversationOptions) {
  const { tools, ...repo } = await repositoryTools(input, () => {});
  return {
    ...repo,
    names: tools.map((tool) => tool.name),
    run: async (name: string, args: unknown) => {
      const tool = tools.find((tool) => tool.name === name)!;
      const { content, isError } = await tool.run(tool.schema.parse(args), "call");
      return { content: String(content), failed: !!isError };
    },
  };
}
const INDEX_TOOLS = [
  "search_codebase_index",
  "describe_repository",
  "find_dependents",
  "find_references",
];

it("leads from a question to the lines of a repository that the chat does not hold", async () => {
  const { input, opened } = setup();
  const model = new ScriptedModel(() => [
    [{ tool: "search_codebase_index", input: { query: "payment limits" } }],
    [{ tool: "read_file", input: { repository: "gitlab/pay/limits", path: "src/Limits.java" } }],
    [{ text: "It is checked there.\nAF_SOURCES: gitlab/pay/limits//src/Limits.java:2" }],
  ]);
  const answer = await runConversation({ ...input, model: model.languageModel("chat") });
  const [first, , last] = model.requests;
  expect(first!.system).toContain("Codebase index");
  expect(first!.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(INDEX_TOOLS));
  expect(JSON.stringify(last!.messages)).toContain("check();");
  expect(opened).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ provider: "gitlab", slug: "pay/limits" }),
  );
  expect(answer.citations).toMatchObject([
    { path: "src/Limits.java", startLine: 2, sha, discovery: { slug: "pay/limits" } },
  ]);
});

it("tells the model of the index only where a turn can use it", async () => {
  const { input } = setup();
  expect((await open(input)).indexed).toBe(true);
  const working = { ...input, repository: access("") };
  for (const without of [
    { ...input, codebaseIndex: undefined },
    // Without access to repositories, what it says could not be checked.
    { ...input, discovery: undefined },
    { ...working, reviewEvidence: "Review" },
    { ...working, setupEnvironment: "PAY/app" },
    { ...working, publicationRevision: crypto.randomUUID() },
  ]) {
    const { indexed, names } = await open(without);
    expect(indexed).toBe(false);
    expect(names.filter((name) => INDEX_TOOLS.includes(name))).toEqual([]);
  }
  const model = new ScriptedModel(() => [[{ text: "Hello." }]]);
  await runConversation({ ...input, codebaseIndex: undefined, model: model.languageModel("chat") });
  expect(model.requests[0]!.system).not.toContain("odebase index");
});

describe("search_codebase_index", () => {
  it("names each repository as the reading tools want it", async () => {
    const { input, index, events } = setup();
    const { run } = await open(input);
    const { content } = await run("search_codebase_index", { query: " limits ceiling " });
    expect(index.search).toHaveBeenCalledExactlyOnceWith("limits ceiling");
    expect(content.split("\n")).toEqual([
      "2 of 6 repositories that have some of this, the best first. As of 2026-12-20.",
      "",
      "gitlab/pay/limits (Java)",
      "  Checks payments against the limits of an account.",
      "  src/Limits.java: Limits :3",
      "",
      "WEB/shop, as of 2026-12-18",
      "  README.md",
      "",
      "Names that have all of these words, for find_references",
      "  endpoint /limits/check: provided by 1, used by 2",
      "",
      "In no repository: ceiling",
    ]);
    // People see the same, and what was asked.
    expect(events.at(-1)).toMatchObject({
      tool: "search_codebase_index",
      phase: "finished",
      detail: { query: "limits ceiling" },
      output: content,
    });
    for (const repository of ["gitlab/pay/limits", "WEB/shop"])
      expect(await run("read_file", { repository, path: "src/Limits.java" })).toMatchObject({
        failed: false,
      });
  });

  it("says when nothing has the words, and when the user can read nothing", async () => {
    const { input, index } = setup();
    index.search.mockResolvedValueOnce({ hits: [], more: 0, names: [], unknown: ["pulsar"] });
    const { run } = await open(input);
    const { content } = await run("search_codebase_index", { query: "pulsar" });
    expect(content).toMatch(/^No repository has any of this\./);
    expect(content).toContain("In no repository: pulsar");
    index.repositories.mockResolvedValueOnce(new Map());
    const { content: nothing } = await run("search_codebase_index", { query: "limits" });
    expect(nothing).toBe("The codebase index has no repository that the user can read.");
    expect(index.search).toHaveBeenCalledTimes(1);
  });

  it("leaves out a line that may hold a credential", async () => {
    const { input, index } = setup();
    const [hit] = (await index.search("")).hits;
    index.search.mockResolvedValueOnce({
      hits: [{ ...hit!, about: "Call it with Bearer abcdefghij1234567890" }],
      more: 0,
      names: [],
      unknown: [],
    });
    const { content } = await (await open(input)).run("search_codebase_index", { query: "limits" });
    expect(content).toContain("gitlab/pay/limits");
    expect(content).not.toContain("Bearer");
  });
});

describe("describe_repository", () => {
  it("says what it is, what ties it to others, and whose files are meant", async () => {
    const { input, index } = setup();
    const { run } = await open(input);
    const { content } = await run("describe_repository", { repository: "gitlab/pay/limits" });
    expect(index.describe).toHaveBeenCalledExactlyOnceWith("1");
    expect(content.split("\n")).toEqual([
      "gitlab/pay/limits, commit aaaaaaaa of main, as of 2026-12-20",
      "Checks payments against the limits of an account.",
      "Java, Spring Boot, 41 files",
      "Owner: limits-team. Code owners: @pay/limits. Topics: payments",
      "",
      "Provides",
      "  14 endpoints: /limits/check [POST] (src/Client.java:12) and 13 more",
      "  1 package: com.acme:limits [1.2.0]",
      "",
      "Is used (in their files) by 3 repositories",
      "  WEB/shop, by 1 name: endpoint /limits/check [POST] (src/Client.java:12)",
      "  and 2 more",
    ]);
  });

  it("falls back on the readme, and says so when a repository is empty", async () => {
    const { input, index } = setup();
    index.describe.mockResolvedValueOnce({
      ...limits,
      summary: "",
      description: "Limits",
      sha: null,
      branch: null,
      provides: [],
      usedBy: { count: 0, repositories: [] },
    });
    const { content } = await (
      await open(input)
    ).run("describe_repository", { repository: "pay/limits" });
    expect(content.split("\n")).toEqual([
      "gitlab/pay/limits, as of 2026-12-20",
      "Limits",
      "Java, Spring Boot, 41 files",
      "Owner: limits-team. Code owners: @pay/limits. Topics: payments",
      "Readme: # Limits",
    ]);
  });

  it("lists every name of one kind", async () => {
    const { input, index, events } = setup();
    const { run } = await open(input);
    const ask = (names: string) => run("describe_repository", { repository: "pay/limits", names });
    expect((await ask("endpoint")).content.split("\n")).toEqual([
      "gitlab/pay/limits, commit aaaaaaaa of main, as of 2026-12-20",
      "",
      "Provides 120 endpoints",
      "  /limits/{id} [POST] (src/Client.java:12, 2 files)",
      "  and 119 more",
    ]);
    expect(index.names).toHaveBeenCalledExactlyOnceWith("1", "endpoint");
    expect(events.at(-1)?.detail).toEqual({ query: "pay/limits (endpoints)" });
    index.names.mockResolvedValueOnce({
      branch: "main",
      sha,
      asOf,
      provides: none,
      uses: none,
    });
    expect((await ask("topic")).content).toContain("The codebase index knows no topics");
    expect(index.describe).not.toHaveBeenCalled();
  });

  it.each([
    ["pay/limits", "1"],
    ["PAY/Limits", "1"],
    ["https://gitlab.example.com/pay/limits.git", "1"],
    ["https://gitlab.example.com/pay/limits/-/tree/main", "1"],
    // By its name in the catalog, on the host, and by the end of that alone.
    ["WEB/shop", "2"],
    ["web/Shop", "2"],
    ["shop", "2"],
  ])("finds a repository that is called %s", async (repository, id) => {
    const { input, index } = setup();
    await (await open(input)).run("describe_repository", { repository });
    expect(index.describe).toHaveBeenCalledExactlyOnceWith(id);
  });

  it("asks which one is meant, and says when there is none", async () => {
    const { input, index } = setup();
    const { run } = await open(input);
    const { content } = await run("describe_repository", { repository: "limits" });
    expect(content).toContain("gitlab/pay/limits, gitlab/old/limits");
    const { content: missing } = await run("describe_repository", { repository: "pay/gone" });
    expect(missing).toMatch(/^The codebase index has no such repository\./);
    expect(index.describe).not.toHaveBeenCalled();
  });
});

describe("find_dependents", () => {
  it("lists what a change reaches directly and through others", async () => {
    const { input, index, events } = setup();
    const { run } = await open(input);
    const { content } = await run("find_dependents", { repository: "pay/limits" });
    expect(index.dependents).toHaveBeenCalledExactlyOnceWith("1");
    expect(content.split("\n")).toEqual([
      "gitlab/pay/limits, commit aaaaaaaa of main, as of 2026-12-20",
      "",
      "Used directly (in their files) by 1 repository",
      "  WEB/shop, by 1 name: endpoint /limits/check [POST] (src/Client.java:12)",
      "",
      "May be reached through those, by packages, images and templates: 31 more repositories",
      "  gitlab/old/limits, through WEB/shop: package com.acme:shop [4.0] (src/Client.java:12)",
      "  and 30 more",
    ]);
    expect(events.at(-1)).toMatchObject({
      tool: "find_dependents",
      detail: { query: "pay/limits" },
    });
    // Each of them can be opened then.
    const read = { repository: "gitlab/old/limits", path: "src/Limits.java" };
    expect((await run("read_file", read)).failed).toBe(false);
  });

  it("says when nothing uses it", async () => {
    const { input, index } = setup();
    index.dependents.mockResolvedValueOnce({
      branch: "main",
      sha,
      asOf,
      direct: { count: 0, repositories: [] },
      indirect: { count: 0, repositories: [] },
    });
    const { content } = await (
      await open(input)
    ).run("find_dependents", { repository: "pay/limits" });
    expect(content.split("\n")[1]).toBe("No repository uses anything that it provides.");
  });
});

describe("find_references", () => {
  it("lists who provides, uses, declares and mentions a name", async () => {
    const { input, index } = setup();
    const { run } = await open(input);
    const { content } = await run("find_references", { name: "/limits/check" });
    expect(index.references).toHaveBeenCalledExactlyOnceWith("/limits/check", undefined);
    expect(content.split("\n")).toEqual([
      "/limits/check",
      "",
      "Provided by 1 repository",
      "  gitlab/pay/limits: endpoint /limits/check [POST]",
      "",
      "Used by 2 repositories",
      "  WEB/shop: endpoint /limits/check [POST] (src/Client.java:12)",
      "  gitlab/old/limits: endpoint /limits/check (src/Client.java:12)",
      "",
      "How they use it: POST in 1, not given in 1",
      "",
      "Declared in 1 place",
      "  gitlab/pay/limits: LimitCheck (src/Limits.java:9)",
      "",
      "In the text of 1 repository",
      "  gitlab/old/limits: docs/api.md and 2 other files",
    ]);
  });

  it("says what a filter left out, and which names are close", async () => {
    const { input, index, events } = setup();
    const { run } = await open(input);
    const empty = {
      repositories: 0,
      provides: none,
      uses: none,
      details: [],
      close: [],
      declared: { count: 0, places: [] },
      mentioned: { count: 0, repositories: [] },
    };
    index.references.mockResolvedValueOnce({
      ...empty,
      repositories: 7,
      details: [
        { detail: "3.1.0", count: 4 },
        { detail: "3.2.0", count: 2 },
      ],
    });
    const { content } = await run("find_references", { name: "com.acme:common", filter: "2." });
    expect(index.references).toHaveBeenLastCalledWith("com.acme:common", "2.");
    expect(content.split("\n")).toEqual([
      "com.acme:common",
      "",
      '7 repositories provide or use it, and none fits "2.".',
      "",
      "How they use it: 3.1.0 in 4, 3.2.0 in 2",
    ]);
    expect(events.at(-1)?.detail).toEqual({ query: "com.acme:common (2.)" });
    index.references.mockResolvedValueOnce({ ...empty, close: ["package com.acme:common-lib"] });
    const { content: close } = await run("find_references", { name: "common" });
    expect(close.split("\n")).toEqual([
      "No repository provides, uses or declares common.",
      "Names that are close: package com.acme:common-lib",
    ]);
  });

  it("has one line for a repository, whatever it has the name as", async () => {
    const { input, index } = setup();
    const found = await index.references("");
    const called = link("2", { kind: "service", name: "limits", detail: "" });
    index.references.mockResolvedValueOnce({
      ...found,
      uses: { count: 2, links: [link("2"), link("3"), called] },
    });
    const { content } = await (await open(input)).run("find_references", { name: "/limits/check" });
    expect(content).toContain(
      [
        "Used by 2 repositories",
        "  WEB/shop: endpoint /limits/check [POST] (src/Client.java:12), service limits (src/Client.java:12)",
        "  gitlab/old/limits: endpoint /limits/check [POST] (src/Client.java:12)",
        "",
      ].join("\n"),
    );
  });

  it("does not list more than a model can use, and says how to narrow it down", async () => {
    const { input, index } = setup();
    const many = Array.from({ length: 40 }, (_, i) => String(i));
    index.repositories.mockResolvedValue(
      new Map(many.map((id) => [id, { provider: "gitlab", slug: "web/app" + id }])),
    );
    const found = await index.references("");
    index.references.mockResolvedValueOnce({
      ...found,
      uses: { count: 300, links: many.map((id) => link(id)) },
    });
    const { content } = await (await open(input)).run("find_references", { name: "/limits/check" });
    expect(content.match(/\/app\d+: endpoint .*Client/g)).toHaveLength(25);
    expect(content).toContain("  and 275 more. Narrow it down with filter");
  });
});

describe("the repositories that answers lead to", () => {
  it("can become the working repository when the user may write to them", async () => {
    const { input } = setup();
    const propose = async (repository: string) => {
      const repo = await open(input);
      await repo.run("search_codebase_index", { query: "limits" });
      const { failed } = await repo.run("propose_repository", { repository });
      return failed ? undefined : repo.discovery!.workIn?.slug;
    };
    expect(await propose("gitlab/pay/limits")).toBe("pay/limits");
    expect(await propose("WEB/shop")).toBeUndefined();
    // Nothing has named it yet.
    expect(await propose("gitlab/old/limits")).toBeUndefined();
  });

  it("can be named by their end while only one is meant", async () => {
    const { input, opened } = setup();
    const { run } = await open(input);
    const read = (repository: string) => run("read_file", { repository, path: "src/Limits.java" });
    expect((await read("pay/limits")).content).toContain("No repository has that name here.");
    await run("search_codebase_index", { query: "limits" });
    const { content, failed } = await read("Pay/Limits");
    expect(failed).toBe(false);
    // The answer has the name that citations need.
    expect(content).toContain('"repository":"gitlab/pay/limits"');
    expect((await read("limits")).failed).toBe(false);
    expect(opened).toHaveBeenCalledTimes(1);
    await run("find_references", { name: "/limits/check" });
    expect((await read("limits")).content).toContain("No repository has that name here.");
  });

  it("are the chat's own when it holds them, with their pin and draft", async () => {
    const current = content({ provider: "gitlab", ref: "main", sha }, crypto.randomUUID(), [
      { path: "src/Limits.java", before: null, after: "class Draft {}", mode: "100644" },
    ]);
    const { input, opened } = setup({
      repository: access("class Limits {}"),
      repositoryName: "WEB/shop",
      drafts: { current, editable: false, recovery: false, diff: async () => [] },
    });
    const { run } = await open(input);
    await run("search_codebase_index", { query: "limits" });
    const { content: text } = await run("read_file", {
      repository: "WEB/shop",
      path: "src/Limits.java",
    });
    expect(text).toContain("class Draft {}");
    expect(opened).not.toHaveBeenCalled();
  });

  it("can be opened in one turn up to a limit that leaves room to follow a chain", async () => {
    const { input, index } = setup();
    const many = Array.from({ length: 11 }, (_, i) => String(i));
    index.repositories.mockResolvedValue(
      new Map(many.map((id) => [id, { provider: "gitlab", slug: "pay/app" + id }])),
    );
    const found = await index.references("");
    index.references.mockResolvedValueOnce({
      ...found,
      uses: { count: 11, links: many.map((id) => link(id)) },
      provides: none,
      declared: { count: 0, places: [] },
      mentioned: { count: 0, repositories: [] },
    });
    const { run } = await open(input);
    await run("find_references", { name: "/limits/check" });
    const failed = [];
    for (const id of many)
      failed.push(
        (await run("list_files", { repository: "gitlab/pay/app" + id, path: "" })).failed,
      );
    expect(failed).toEqual([...many.slice(1).map(() => false), true]);
  });
});

it("fails closed when it is not known what the user may read, and says how to go on", async () => {
  const { input, index, events } = setup();
  const { run } = await open(input);
  index.repositories.mockRejectedValueOnce(new RepositoryError("unavailable"));
  expect(await run("find_references", { name: "/limits/check" })).toMatchObject({ failed: true });
  expect(index.references).not.toHaveBeenCalled();
  index.search.mockRejectedValueOnce(new Error("password=PRIVATE"));
  const { content, failed } = await run("search_codebase_index", { query: "limits" });
  expect(failed).toBe(true);
  expect(content).toContain("search_repositories");
  expect(JSON.stringify(events)).not.toContain("PRIVATE");
});
