import { indexDatabase } from "@af/codebase-index/testing";
import { commitToFixture, createGitFixture } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { HostedProject, RepositoryHost } from "../src/hosts";
import { runOnce, type RunOptions } from "../src/run";

/** A host whose repositories are folders of this machine, and an empty index. */
async function job(repositories: Record<string, Record<string, string> | null>) {
  const { pool, store, reader } = await indexDatabase();
  const fixtures = new Map<string, Awaited<ReturnType<typeof createGitFixture>> | null>();
  for (const [slug, files] of Object.entries(repositories)) {
    const fixture = files && (await createGitFixture(files));
    if (fixture) onTestFinished(() => fixture.cleanup());
    fixtures.set(slug, fixture);
  }
  const heads = new Map([...fixtures].map(([slug, fixture]) => [slug, fixture?.head]));
  const archived = new Set<string>();
  const listed = (slug: string): HostedProject => ({
    provider: "gitlab",
    hostId: slug,
    slug,
    description: "",
    topics: [],
    branch: "main",
    head: heads.get(slug) ?? "f".repeat(40),
    archived: archived.has(slug),
  });
  const gitlab: RepositoryHost = {
    provider: "gitlab",
    scopes: { names: ["pay"], except: [] },
    async *list(name) {
      await Promise.resolve();
      const found = [...fixtures.keys()].filter((slug) => slug.startsWith(name + "/"));
      if (!found.length) throw new Error("No group is called this.");
      yield found.map(listed);
    },
    remote: (slug) => ({ url: "file://" + (fixtures.get(slug)?.path ?? "/nowhere"), env: {} }),
  };
  const github: RepositoryHost = {
    ...gitlab,
    provider: "github",
    scopes: { names: [], except: [] },
  };
  const logged: { severity: string; message: string; fields?: object }[] = [];
  const run = (more: Partial<RunOptions> = {}) =>
    runOnce({
      store,
      hosts: { gitlab, github },
      atOnce: 2,
      log: (severity, message, fields) =>
        logged.push({ severity, message, ...(fields && { fields }) }),
      signal: new AbortController().signal,
      ...more,
    });
  const lastRun = async () => {
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT finished_at IS NOT NULL AS finished,listed,read,failed,removed,summarized,waiting,problem
       FROM runs ORDER BY id DESC LIMIT 1`,
    );
    return rows[0]!;
  };
  return { pool, store, reader, gitlab, fixtures, heads, archived, logged, run, lastRun };
}

const service = (name: string) => ({
  "README.md": `# ${name}`,
  [`src/${name}.java`]: `class ${name} {}`,
});
const nothing = { listed: 0, read: 0, failed: 0, removed: 0, summarized: 0, waiting: 0 };

describe.skipIf(!hasTestDatabase)("a run of the job", { timeout: 20_000 }, () => {
  it("reads all repositories, then only what changed, and forgets what is gone", async () => {
    const { run, lastRun, reader, fixtures, heads } = await job({
      "pay/limits": service("Limits"),
      "pay/ledger": service("Ledger"),
    });
    expect(await run()).toBe(true);
    const done = { ...nothing, finished: true, problem: null };
    expect(await lastRun()).toEqual({ ...done, listed: 2, read: 2 });
    const ids = (await reader.repositories()).map(({ id }) => id);
    expect((await reader.references("Limits", undefined, ids)).declared.places).toMatchObject([
      { place: { path: "src/Limits.java", line: 1 } },
    ]);

    expect(await run()).toBe(true);
    expect(await lastRun()).toEqual({ ...done, listed: 2 });

    const head = await commitToFixture(fixtures.get("pay/limits")!, {
      "src/New.java": "class Ceiling {}",
    });
    heads.set("pay/limits", head);
    fixtures.delete("pay/ledger");
    expect(await run()).toBe(true);
    expect(await lastRun()).toEqual({ ...done, listed: 1, read: 1, removed: 1 });
    const left = await reader.repositories();
    expect(left.map(({ slug }) => slug)).toEqual(["pay/limits"]);
    const { declared } = await reader.references("Ceiling", undefined, [left[0]!.id]);
    expect(declared.count).toBe(1);
  });

  it("leaves out what the settings leave out", async () => {
    const { run, gitlab, reader } = await job({
      "pay/limits": service("Limits"),
      "pay/old/ledger": service("Ledger"),
    });
    gitlab.scopes = { names: ["pay"], except: ["pay/old"] };
    expect(await run()).toBe(true);
    expect((await reader.repositories()).map(({ slug }) => slug)).toEqual(["pay/limits"]);
  });

  it("keeps all it has when a group cannot be listed, or suddenly lists nothing", async () => {
    const { run, lastRun, gitlab, reader } = await job({ "pay/limits": service("Limits") });
    await run();
    gitlab.scopes = { names: ["pay", "typo"], except: [] };
    expect(await run()).toBe(false);
    expect(await lastRun()).toMatchObject({
      removed: 0,
      problem: "typo: No group is called this.",
    });
    gitlab.scopes = { names: ["pay"], except: [] };
    gitlab.list = async function* () {
      yield await Promise.resolve([]);
    };
    expect(await run()).toBe(false);
    expect(await lastRun()).toMatchObject({
      listed: 0,
      removed: 0,
      problem: "pay: It has no repository whose code the account can read.",
    });
    expect(await reader.repositories()).toHaveLength(1);
  });

  it("forgets a repository that was archived, also when nothing else of that name is left", async () => {
    const { run, lastRun, archived, gitlab, reader } = await job({
      "pay/limits": service("Limits"),
      "old/tool": service("Tool"),
    });
    gitlab.scopes = { names: ["pay", "old"], except: [] };
    expect(await run()).toBe(true);
    archived.add("old/tool");
    expect(await run()).toBe(true);
    expect(await lastRun()).toMatchObject({ listed: 1, removed: 1, problem: null });
    expect((await reader.repositories()).map(({ slug }) => slug)).toEqual(["pay/limits"]);
  });

  it("goes on without a repository that cannot be read, and tries it again", async () => {
    const { run, lastRun, logged, pool } = await job({
      "pay/broken": null,
      "pay/limits": service("Limits"),
    });
    expect(await run()).toBe(true);
    expect(await lastRun()).toMatchObject({ read: 1, failed: 1, waiting: 1, problem: null });
    const warnings = logged.filter(({ severity }) => severity === "WARNING");
    expect(warnings).toHaveLength(3);
    expect(warnings[0]!.fields).toMatchObject({ repository: "pay/broken" });
    expect(logged.at(-1)!.message).toContain("except for some repositories");
    const { rows } = await pool.query("SELECT slug FROM repositories WHERE failure IS NOT NULL");
    expect(rows).toEqual([{ slug: "pay/broken" }]);
  });

  it("reads what changed before it tries again what could not be read in the last night", async () => {
    const broken = Array.from({ length: 12 }, (_, n) => ["pay/broken" + n, null] as const);
    const { run, lastRun, fixtures, heads, pool } = await job({
      "pay/limits": service("Limits"),
      ...Object.fromEntries(broken),
    });
    expect(await run()).toBe(true);
    await pool.query("UPDATE repositories SET attempted_at=now()-interval '24 hours'");
    const files = { "src/New.java": "class Ceiling {}" };
    heads.set("pay/limits", await commitToFixture(fixtures.get("pay/limits")!, files));
    expect(await run({ atOnce: 1 })).toBe(true);
    expect(await lastRun()).toMatchObject({ read: 1, failed: 12, waiting: 12, problem: null });
  });

  it("is done when the few that are left cannot be read", async () => {
    const broken = Array.from({ length: 4 }, (_, n) => ["pay/broken" + n, null] as const);
    const { run, lastRun, pool } = await job({
      ...Object.fromEntries(broken),
      "pay/limits": service("Limits"),
    });
    await run();
    await pool.query("UPDATE repositories SET attempted_at=now()-interval '24 hours'");
    expect(await run({ atOnce: 1 })).toBe(true);
    expect(await lastRun()).toMatchObject({ read: 0, failed: 4, waiting: 4, problem: null });
  });

  it("is not done when there are only a few and none of them can be read", async () => {
    const { run, lastRun } = await job({ "pay/broken": null, "pay/gone": null });
    expect(await run()).toBe(false);
    expect((await lastRun()).problem).toMatch(/^No repository could be read: /);
  });

  it("reads a repository without the one file that it cannot make sense of", async () => {
    // Lists in lists, deeper than what reads YAML can follow.
    const deep = ("- ".repeat(2400) + "\n").repeat(40);
    const { run, lastRun, logged, pool } = await job({
      "pay/limits": { ...service("Limits"), "deep.yaml": deep },
    });
    expect(await run()).toBe(true);
    expect(await lastRun()).toMatchObject({ read: 1, failed: 0 });
    const warnings = logged.filter(({ severity }) => severity === "WARNING");
    expect(warnings).toEqual([
      {
        severity: "WARNING",
        message: "Could not read a file",
        fields: {
          repository: "pay/limits",
          path: "deep.yaml",
          reason: "Maximum call stack size exceeded",
        },
      },
    ]);
    const { rows } = await pool.query(`SELECT path,names FROM files ORDER BY path COLLATE "C"`);
    expect(rows).toEqual([
      { path: "README.md", names: [] },
      { path: "deep.yaml", names: [] },
      { path: "src/Limits.java", names: ["Limits"] },
    ]);
  });

  it("gives up when nothing can be read at all", async () => {
    const broken = Object.fromEntries(Array.from({ length: 12 }, (_, n) => ["pay/app" + n, null]));
    const { run, lastRun, logged } = await job(broken);
    expect(await run({ atOnce: 1 })).toBe(false);
    expect(await lastRun()).toMatchObject({ read: 0, failed: 10 });
    expect((await lastRun()).problem).toMatch(/^No repository could be read: /);
    expect(logged.at(-1)).toMatchObject({ severity: "ERROR" });
  });

  it("hands back what it holds when it is stopped, for the next to go on with", async () => {
    const { run, lastRun, gitlab, pool } = await job({
      "pay/limits": service("Limits"),
      "pay/ledger": service("Ledger"),
    });
    const stop = new AbortController();
    const remote = gitlab.remote.bind(gitlab);
    gitlab.remote = (slug) => {
      stop.abort();
      return remote(slug);
    };
    expect(await run({ atOnce: 1, signal: stop.signal })).toBe(false);
    expect(await lastRun()).toMatchObject({
      finished: true,
      read: 0,
      failed: 0,
      waiting: 2,
      problem: "The run was stopped before it was done.",
    });
    const { rows } = await pool.query("SELECT claim,attempts FROM repositories");
    expect(rows).toEqual(Array(2).fill({ claim: null, attempts: 0 }));
    gitlab.remote = remote;
    expect(await run()).toBe(true);
    expect(await lastRun()).toMatchObject({ read: 2, waiting: 0 });
  });

  it("reads everything again when it resets the index, once for each reset", async () => {
    const { run, lastRun, logged, reader } = await job({
      "pay/limits": service("Limits"),
      "pay/ledger": service("Ledger"),
    });
    await run();
    const resetBefore = new Date();
    expect(await run({ resetBefore })).toBe(true);
    expect(await lastRun()).toMatchObject({ listed: 2, read: 2, problem: null });
    expect(logged.find(({ message }) => message === "Reset the index")!.fields).toEqual({
      repositories: 2,
      readBefore: resetBefore,
    });
    // Cloud Run tries a run again with the same settings.
    expect(await run({ resetBefore })).toBe(true);
    expect(await lastRun()).toMatchObject({ read: 0 });
    expect(await reader.repositories()).toHaveLength(2);
  });

  it("does not reset an index that it could not fill again", async () => {
    const { run, lastRun, gitlab, reader } = await job({ "pay/limits": service("Limits") });
    await run();
    gitlab.scopes = { names: ["pay", "typo"], except: [] };
    expect(await run({ resetBefore: new Date() })).toBe(false);
    expect(await lastRun()).toMatchObject({
      read: 0,
      problem:
        "typo: No group is called this.\nThe index was not reset, because not everything could be listed.",
    });
    expect(await reader.repositories()).toHaveLength(1);
  });

  it("tells how far it is while it goes on", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    const { run, lastRun, gitlab, logged } = await job({ "pay/limits": service("Limits") });
    const list = gitlab.list.bind(gitlab);
    let during: object | undefined;
    gitlab.list = async function* (name, signal) {
      yield* list(name, signal);
      vi.advanceTimersByTime(60_000);
      await vi.waitFor(async () => expect((await lastRun()).listed).toBe(1));
      during = await lastRun();
    };
    expect(await run()).toBe(true);
    expect(during).toMatchObject({ finished: false, listed: 1, read: 0, waiting: 1 });
    expect(logged[0]).toMatchObject({ severity: "INFO", message: "Reading repositories" });
    expect(await lastRun()).toMatchObject({ finished: true, read: 1 });
  });
});

describe.skipIf(!hasTestDatabase)("the summaries of a run", () => {
  function model(answer: () => string) {
    return new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: await Promise.resolve(answer()) }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      }),
    });
  }

  it("are written once, until a repository says something else about itself", async () => {
    const { run, lastRun, reader, fixtures, heads } = await job({
      "pay/limits": service("Limits"),
      "pay/ledger": service("Ledger"),
    });
    const sums = model(() => "Caps transfers.");
    await run({ model: sums });
    expect(await lastRun()).toMatchObject({ read: 2, summarized: 2 });
    const change = async (files: Record<string, string>) => {
      heads.set("pay/limits", await commitToFixture(fixtures.get("pay/limits")!, files));
      await run({ model: sums });
      return lastRun();
    };
    expect(await change({ "src/B.java": "class B {}" })).toMatchObject({ read: 1, summarized: 0 });
    expect(await change({ "README.md": "# Ceilings" })).toMatchObject({ read: 1, summarized: 1 });
    expect(sums.doGenerateCalls).toHaveLength(3);
    const [first] = await reader.repositories();
    expect((await reader.describe(first!.id, [first!.id]))!.summary).toBe("Caps transfers.");
  });

  it("end when the model does not answer, and what was read stays", async () => {
    const names = Array.from({ length: 7 }, (_, n) => "App" + n);
    const { run, lastRun, reader } = await job(
      Object.fromEntries(names.map((name) => ["pay/" + name, service(name)])),
    );
    let calls = 0;
    const down = model(() => {
      calls++;
      throw new Error("The model is not there.");
    });
    expect(await run({ atOnce: 1, model: down })).toBe(false);
    expect(await lastRun()).toMatchObject({ read: 7, summarized: 0 });
    expect((await lastRun()).problem).toMatch(/^No summaries: /);
    expect(calls).toBe(5);
    expect(await reader.repositories()).toHaveLength(7);
  });
});
