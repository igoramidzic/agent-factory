import { randomUUID } from "node:crypto";
import { initialState } from "@af/core";
import { describe, expect, it } from "vitest";
import { migrate, syncCatalog } from "../src/index";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "../src/testing";
import { config, seedUser } from "./helpers";

const chat = (requesterId: string, analystSessionId?: string) => ({
  requesterId,
  analystSessionId,
  requestId: randomUUID(),
  title: "Search",
  prompt: "Who calls this?",
  state: initialState(),
  options: { workflow: "conversation" as const },
});

async function login(db: TestDatabase, userId: string, tokenHash: string) {
  const { id } = await db.store.createApiToken({
    userId,
    tokenHash,
    name: "Login",
    gitlabSession: true,
  });
  expect(
    await db.store.connectAnalyst(userId, tokenHash, {
      sealed: "sealed-" + tokenHash,
      expiresAt: new Date(Date.now() + 60000),
    }),
  ).toBe(true);
  return id;
}

describe.skipIf(!hasTestDatabase)("Analyst session isolation", () => {
  it("leaves pre-upgrade tokens and chats unbound, even after a new login", async ({
    onTestFinished,
  }) => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const { pool, store } = db;
    const user = await seedUser(db, "user@example.com");
    await store.createApiToken({ userId: user.id, tokenHash: "old", name: "gitlab sign-in" });
    const task = await store.createTask(chat(user.id));
    await pool.query(`ALTER TABLE tasks DROP COLUMN analyst_session_id;
      ALTER TABLE api_tokens DROP COLUMN analyst_grant, DROP COLUMN analyst_expires_at, DROP COLUMN gitlab_session;
      DELETE FROM schema_migrations WHERE version='0037_analyst_sessions'`);
    expect(await migrate(pool)).toEqual(["0037_analyst_sessions"]);
    await login(db, user.id, "new");
    expect(await store.findUserByTokenHash("old")).toEqual(user);
    expect(
      await store.connectAnalyst(user.id, "old", {
        sealed: "denied",
        expiresAt: new Date(Date.now() + 60000),
      }),
    ).toBe(false);
    expect(await store.getTask(task.id)).toEqual(task);
    expect(await store.analystGrant(task.id, user.id)).toBeNull();
  });

  it("requires the same login and owner and clears expired and revoked grants", async ({
    onTestFinished,
  }) => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const { store, pool } = db;
    const user = await seedUser(db, "owner@example.com");
    const other = await seedUser(db, "other@example.com", true);
    const first = await login(db, user.id, "first");
    const second = await login(db, user.id, "second");
    expect(await store.findUserByTokenHash("first")).toEqual({
      ...user,
      gitlabSession: true,
      analystSessionId: first,
    });
    const invalid = { sealed: "invalid", expiresAt: new Date(Date.now() + 60000) };
    expect(await store.connectAnalyst(other.id, "first", invalid)).toBe(false);
    expect(
      await store.connectAnalyst(user.id, "first", { ...invalid, expiresAt: new Date(0) }),
    ).toBe(false);
    await store.createMcpToken(user.id, "MCP", "mcp");
    expect(await store.connectAnalyst(user.id, "mcp", invalid)).toBe(false);
    expect(await store.findUserByTokenHash("mcp", true)).toEqual(user);
    const input = chat(user.id, first);
    const task = await store.createTask(input);
    const retry = await store.createTask({ ...input, analystSessionId: second });
    expect(retry.replayed).toBe(true);
    expect(await store.analystGrant(task.id, user.id)).toBe("sealed-first");
    expect(await store.analystGrant(task.id, other.id)).toBeNull();
    const mismatched = await store.createTask(chat(other.id, first));
    expect(await store.analystGrant(mismatched.id, other.id)).toBeNull();
    const box = await store.createTask({ ...chat(user.id, first), options: {} });
    expect(await store.analystGrant(box.id, user.id)).toBeNull();

    await pool.query("UPDATE api_tokens SET analyst_expires_at=now() WHERE id=$1", [first]);
    expect(await store.analystGrant(task.id, user.id)).toBeNull();
    expect(await store.findUserByTokenHash("first")).toEqual({ ...user, gitlabSession: true });
    await login(db, other.id, "third");
    const retained = async () =>
      (
        await pool.query<{ token_hash: string }>(
          "SELECT token_hash FROM api_tokens WHERE analyst_grant IS NOT NULL ORDER BY token_hash",
        )
      ).rows;
    expect(await retained()).toEqual([{ token_hash: "second" }, { token_hash: "third" }]);
    const active = await store.createTask(chat(user.id, second));
    await store.revokeApiToken("second");
    expect(await store.connectAnalyst(user.id, "second", invalid)).toBe(false);
    expect(await store.analystGrant(active.id, user.id)).toBeNull();
    expect(await retained()).toEqual([{ token_hash: "third" }]);
    await store.revokeApiTokens(other.id);
    expect(await retained()).toEqual([]);
  });

  it("changes login only on a new idle turn and drops mixed-session steering and queued access", async ({
    onTestFinished,
  }) => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const { store } = db;
    const { id } = await seedUser(db, "owner@example.com");
    const first = await login(db, id, "first");
    const second = await login(db, id, "second");
    const task = await store.createTask(chat(id, first));
    const grant = () => store.analystGrant(task.id, id);
    const post = (session?: string, queue = false, key = randomUUID()) =>
      store.postMessage(
        task.id,
        "Check again",
        key,
        undefined,
        undefined,
        queue,
        undefined,
        session,
      );
    const key = randomUUID();
    await post(first, true, key);
    await post(second, true, key);
    expect(await grant()).toBe("sealed-first");
    const events = await store.listEvents(task.id, 0, 10);
    const seq = events.find((e) => e.type === "message.queued")!.seq;
    await store.actOnQueuedMessage(task.id, { action: "edit", seq, text: "Changed" }, second);
    expect(await grant()).toBeNull();
    await post(first);
    expect(await grant()).toBeNull();
    await store.requestCancel(task.id);
    await post(second);
    expect(await grant()).toBe("sealed-second");
    const claimed = await store.claimConversation("conversation:worker", 60000, 1);
    expect(claimed).toMatchObject({ id: task.id, analystConnected: true });
    await post(first);
    expect(await grant()).toBeNull();
    await store.writeConversation(task.id, "conversation:worker", {
      kind: "failed",
      through: (await store.listMessages(task.id, 0)).at(-1)!.seq,
    });
    await post(first);
    expect(await grant()).toBe("sealed-first");
    await post(undefined, true);
    expect(await grant()).toBeNull();
    const projected = JSON.stringify([
      task,
      claimed,
      await store.getTask(task.id),
      await store.listEvents(task.id, 0, 100),
    ]);
    for (const secret of [first, second, "sealed-"]) expect(projected).not.toContain(secret);
  });

  it("binds every working chat in a saved environment to the opening session", async ({
    onTestFinished,
  }) => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const { store, pool } = db;
    await syncCatalog(pool, config(), { scmProvider: "gitlab" });
    const { id } = (await store.findUserByEmail("ada@example.com"))!;
    const repos = (await store.listReposForUser(id)).filter((r) => !r.readOnly);
    const repo = repos[0]!;
    const other = repos[1]!;
    const environment = await store.saveEnvironment(
      id,
      {
        name: "Both",
        profile: "auto",
        repositories: repos.map((r) => ({ tla: r.tlaKey, repo: r.name })),
      },
      repos,
    );
    const session = await login(db, id, "login");
    const task = await store.createTask({
      ...chat(id, session),
      repo,
      environment,
      editRepoIds: [other.id],
      state: {
        ...initialState(),
        intent: "edit",
        baseSha: "a".repeat(40),
        baseBranch: "main",
        pinnedConversation: true,
        pinnedSlug: repo.slug,
        pinnedProvider: repo.scmProvider,
      },
      options: {
        workflow: "conversation",
        contextRepos: [
          {
            id: other.id,
            tlaId: other.tlaId,
            tla: other.tlaKey,
            repo: other.name,
            slug: other.slug,
            revision: { provider: "gitlab", ref: "main", sha: "b".repeat(40) },
          },
        ],
      },
    });
    expect(task.options.environmentThreads).toHaveLength(2);
    for (const { taskId } of task.options.environmentThreads!)
      expect(await store.analystGrant(taskId, id)).toBe("sealed-login");
  });
});
