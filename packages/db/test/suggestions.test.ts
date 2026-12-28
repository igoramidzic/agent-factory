import type { ProjectSuggestion } from "@af/core";
import { describe, expect, it } from "vitest";
import { syncCatalog, type RepositoryWatch, type RequestFindings } from "../src/index";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { config, seedTask } from "./helpers";

const found = (changes: Partial<RequestFindings> = {}): RequestFindings => ({
  number: 42,
  title: "Add retries",
  url: "https://code.test/42",
  provider: "gitlab",
  fingerprint: "one",
  signals: ["checks:a", "thread:t:1"],
  seen: ["checks:a", "thread:t:1", "thread:old:1"],
  suggestions: [
    {
      signals: ["checks:a"],
      action: "fix",
      title: "Fix it",
      reason: "It fails.",
      sources: [{ kind: "check", name: "test" }],
    },
    {
      signals: ["thread:t:1"],
      action: "reply",
      title: "Say why",
      reason: "Asked.",
      reply: "So.",
      sources: [],
    },
  ],
  ...changes,
});

async function setup() {
  const db = await createTestDatabase();
  const { store, pool } = db;
  await syncCatalog(pool, config(), { scmProvider: "gitlab" });
  const user = (await store.findUserByEmail("ada@example.com"))!.id;
  const other = (await store.findUserByEmail("eve@example.com"))!.id;
  const repos = await store.listReposForUser(user);
  const [repo, second] = repos.map(({ id }) => id) as [string, string];
  return { db, pool, store, suggestions: store.suggestions, user, other, repo, second };
}
const titles = (list: { suggestions: { title: string }[] }) =>
  list.suggestions.map(({ title }) => title);

describe.skipIf(!hasTestDatabase)("request suggestions", () => {
  it("hands each due repository to one look, and only while someone uses the project", async () => {
    const { db, pool, suggestions, user, repo, second } = await setup();
    try {
      expect(await suggestions.claim()).toBeNull();
      expect(await suggestions.view(user, [])).toBe(false);
      expect(await suggestions.list(user, [repo])).toEqual({
        suggestions: [],
        checkedAt: null,
        checking: false,
      });
      expect(await suggestions.view(user, [repo, second, repo])).toBe(true);
      const claims = await Promise.all([1, 2, 3].map(() => suggestions.claim()));
      const held = claims.filter((claim) => claim !== null);
      expect(held.map(({ repoId }) => repoId).sort()).toEqual([repo, second].sort());
      expect(await suggestions.view(user, [repo])).toBe(false);
      expect((await suggestions.list(user, [repo])).checking).toBe(true);

      const [first, next] = held as [RepositoryWatch, RepositoryWatch];
      expect(await suggestions.finish(first, 5, [])).toBe(true);
      expect(await suggestions.finish(first, 5, [])).toBe(false);
      const half = await suggestions.list(user, [repo, second]);
      expect(half).toMatchObject({ checkedAt: null, checking: true });
      // A look that found nobody signed in ends without having seen anything.
      expect(await suggestions.finish(next, 5)).toBe(true);
      expect(await suggestions.list(user, [repo, second])).toMatchObject({
        checkedAt: null,
        checking: false,
      });
      expect(await suggestions.claim()).toBeNull();

      // Due again, but nobody has opened the project for a while.
      await pool.query(
        "UPDATE repository_watches SET check_at=now(),viewed_at=now()-interval '8 days'",
      );
      expect(await suggestions.claim()).toBeNull();
      expect(await suggestions.view(user, [repo])).toBe(true);
      expect((await suggestions.claim())?.repoId).toBe(repo);
    } finally {
      await db.cleanup();
    }
  });

  it("ignores a look that took too long and was given to another", async () => {
    const { db, pool, suggestions, user, repo } = await setup();
    try {
      await suggestions.view(user, [repo]);
      const slow = (await suggestions.claim())!;
      await pool.query("UPDATE repository_watches SET check_at=now()");
      const next = (await suggestions.claim())!;
      expect(await suggestions.save(slow, found())).toBe(false);
      expect(await suggestions.finish(slow, 5, [])).toBe(false);
      expect(await suggestions.save(next, found())).toBe(true);
      expect(titles(await suggestions.list(user, [repo]))).toEqual(["Fix it", "Say why"]);
    } finally {
      await db.cleanup();
    }
  });

  it("keeps a suggestion as long as something it is about is left", async () => {
    const { db, suggestions, store, user, other, repo, second } = await setup();
    try {
      await suggestions.view(user, [repo]);
      const watch = (await suggestions.claim())!;
      await suggestions.save(watch, found());
      expect(await suggestions.known(watch)).toEqual([
        {
          number: 42,
          fingerprint: "one",
          // What is gone is forgotten, so it counts as new if it comes back.
          seen: ["checks:a", "thread:t:1"],
          open: expect.arrayContaining([
            expect.objectContaining({ title: "Fix it", signals: ["checks:a"] }),
          ]) as unknown,
        },
      ]);
      const [fix, reply] = (await suggestions.list(user, [repo])).suggestions as [
        ProjectSuggestion,
        ProjectSuggestion,
      ];
      expect((await suggestions.list(user, [second])).suggestions).toEqual([]);
      expect((await suggestions.list(other, [repo])).suggestions).toEqual([]);
      expect(await suggestions.find(other, fix.id)).toBeNull();
      expect(await suggestions.dismiss(other, fix.id)).toBe(false);
      expect(await suggestions.find(user, reply.id)).toMatchObject({
        repoId: repo,
        number: 42,
        action: "reply",
        reply: "So.",
        taskId: null,
      });

      // A chat takes one on. Without the chat it is open again.
      const task = await seedTask(db, user);
      const link = () =>
        db.pool.query("UPDATE request_suggestions SET task_id=$1 WHERE id=$2", [task.id, reply.id]);
      await link();
      expect(titles(await suggestions.list(user, [repo]))).toEqual(["Fix it"]);
      expect(await suggestions.find(user, reply.id)).toMatchObject({ taskId: task.id });
      await db.pool.query("DELETE FROM tasks WHERE id=$1", [task.id]);
      expect(titles(await store.suggestions.list(user, [repo]))).toEqual(["Fix it", "Say why"]);

      expect(await suggestions.dismiss(user, reply.id)).toBe(true);
      expect(await suggestions.find(user, reply.id)).toBeNull();
      await suggestions.save(watch, found({ signals: ["thread:t:1"], suggestions: [] }));
      expect(titles(await suggestions.list(user, [repo]))).toEqual([]);
      // The request was closed, and everything about it goes.
      await suggestions.finish(watch, 5, []);
      expect(await suggestions.known(watch)).toEqual([]);
    } finally {
      await db.cleanup();
    }
  });
});
