import { randomUUID } from "node:crypto";
import { initialState, managedWorkspaceRoute, type WorkspaceRoute } from "@af/core";
import { describe, expect, it } from "vitest";
import { migrate, syncCatalog } from "../src/index";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { config, seedTask, seedUser } from "./helpers";

const route = managedWorkspaceRoute;
const unknownRoute = { target: "local", strategy: "worktree" } as unknown as WorkspaceRoute;
const limits = { max: 2, perUser: 2 };
const conversation = (requesterId: string) => ({
  requesterId,
  requestId: randomUUID(),
  title: "Investigate",
  prompt: "Check the tests",
  state: initialState(),
  options: { workflow: "conversation" as const },
});

describe.skipIf(!hasTestDatabase)("conversation workspace routing", () => {
  it("keeps history and legacy retries when adding a route, and rejects malformed resubmissions", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const user = await seedUser(db, "route-upgrade@example.com");
      const input = conversation(user.id);
      const chat = await store.createTask(input);
      const events = await store.listEvents(chat.id, 0, 10);
      const box = await seedTask(db, user.id);
      await pool.query(`ALTER TABLE tasks DROP COLUMN workspace_route;
        DELETE FROM schema_migrations WHERE version='0033_workspace_route'`);
      expect(await migrate(pool)).toEqual(["0033_workspace_route"]);
      expect(await store.getTask(chat.id)).toEqual({ ...chat, workspaceRoute: route });
      expect(await store.listEvents(chat.id, 0, 10)).toEqual(events);
      expect(await store.getTask(box.id)).toEqual(box);
      expect(box).not.toHaveProperty("workspaceRoute");
      for (const workspaceRoute of [route, undefined])
        expect(await store.createTask({ ...input, workspaceRoute })).toEqual({
          ...chat,
          replayed: true,
        });
      for (const invalid of [null, {}, { ...route, path: "/tmp" }, unknownRoute])
        await expect(
          store.createTask({ ...input, workspaceRoute: invalid as WorkspaceRoute }),
        ).rejects.toMatchObject({ code: "invalid" });
      await expect(
        pool.query("UPDATE tasks SET workspace_route=$1 WHERE id=$2", [unknownRoute, chat.id]),
      ).rejects.toMatchObject({ code: "23514" });
    } finally {
      await db.cleanup();
    }
  });

  it("uses the pinned route through dispatch, worker claim and lease checks", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      await syncCatalog(pool, config(), { scmProvider: "gitlab" });
      const user = (await store.findUserByEmail("ada@example.com"))!;
      const repo = (await store.listReposForUser(user.id)).find((r) => r.name === "ledger")!;
      const revision = { provider: "gitlab", ref: "main", sha: "a".repeat(40) } as const;
      const input = conversation(user.id);
      const chat = await store.createTask({
        ...input,
        workspaceRoute: route,
        repo,
        state: { ...input.state, baseSha: revision.sha, baseBranch: revision.ref },
      });
      const service = "conversation:service";
      expect(await store.claimConversation(service, 60000, 1)).toMatchObject({
        id: chat.id,
        workspaceRoute: route,
      });
      expect(
        await store.writeConversation(chat.id, service, {
          kind: "execute",
          headSha: revision.sha,
          slug: repo.slug,
          request: {
            revision,
            toolCallId: "check",
            operation: { command: "node --version", cwd: ".", timeoutSeconds: 30 },
          },
          checkpoint: {
            through: 0,
            startedAt: Date.now(),
            citations: [],
            usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
            timing: { firstReadMs: null, firstTokenMs: null, firstAnswerMs: null },
          },
        }),
      ).toBe(true);
      const queued = [{ id: chat.id, execution: true, workspaceRoute: route }];
      for (const routes of [[route], undefined])
        expect((await store.queueSnapshot(1, routes)).queued).toMatchObject(queued);
      for (const workspaceRoutes of [[], [unknownRoute]]) {
        expect((await store.queueSnapshot(1, workspaceRoutes)).queued).toEqual([]);
        expect(await store.reserveRunnerStart(chat.id, 2, 60000, 2, workspaceRoutes)).toBeNull();
        expect(await store.claimWork("other", 60000, { ...limits, workspaceRoutes })).toBeNull();
      }
      const box = await seedTask(db, user.id);
      expect((await store.queueSnapshot(1, [])).queued).toMatchObject([{ id: box.id }]);
      expect((await store.claimWork("public", 60000, { ...limits, workspaceRoutes: [] }))?.id).toBe(
        box.id,
      );
      expect(await store.reserveRunnerStart(chat.id, 2, 60000, 2, [route])).toBeTruthy();
      expect(await store.claimWork("other", 60000, { ...limits, workspaceRoutes: [] })).toBeNull();
      const execution = (
        await store.claimWork("managed", 60000, { ...limits, workspaceRoutes: [route] })
      )?.execution;
      expect(execution).toMatchObject({ taskId: chat.id, workspaceRoute: route, revision });
      const lease = execution!.lease;
      expect(await store.holdsLease(chat.id, "managed")).toBe(true);
      expect(await store.executionRequester(chat.id, "managed", lease)).toBe(user.id);

      // Simulate a newer database during a rolling deployment. The older
      // process must stop renewing the lease or providing Git credentials.
      await pool.query("ALTER TABLE tasks DROP CONSTRAINT supported_workspace_route");
      await pool.query("UPDATE tasks SET workspace_route=$1 WHERE id=$2", [unknownRoute, chat.id]);
      expect(await store.holdsLease(chat.id, "managed")).toBe(false);
      expect(await store.executionRequester(chat.id, "managed", lease)).toBeNull();
      expect(await store.executionUpdate(chat.id, "managed", lease, { phase: "heartbeat" })).toBe(
        "lost",
      );
    } finally {
      await db.cleanup();
    }
  });

  it("skips inaccessible destinations before service, dispatch and publication leases", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const user = await seedUser(db, "future-route@example.com");
      const chat = await store.createTask(conversation(user.id));
      await pool.query("ALTER TABLE tasks DROP CONSTRAINT supported_workspace_route");
      await pool.query("UPDATE tasks SET workspace_route=$1 WHERE id=$2", [unknownRoute, chat.id]);
      expect(await store.claimConversation("conversation:old", 60000, 1)).toBeNull();
      // A queue pointer alone cannot authorize dispatch, even during recovery.
      await pool.query("UPDATE tasks SET publication_id=gen_random_uuid() WHERE id=$1", [chat.id]);
      expect((await store.queueSnapshot(1)).queued).toEqual([]);
      expect(await store.reserveRunnerStart(chat.id, 1, 60000)).toBeNull();
      expect(await store.claimWork("old", 60000, { ...limits, publication: true })).toBeNull();
      expect(
        await store.publicationUpdate(chat.id, "old", randomUUID(), { phase: "heartbeat" }),
      ).toBe(false);
      await pool.query("UPDATE tasks SET queued_at=now()-interval '1 hour' WHERE id=$1", [chat.id]);
      expect(await store.recoverConversations(3)).toBe(0);
      expect(await store.recoverExpired(3)).toBe(0);
      expect((await store.getTask(chat.id))?.status).toBe("queued");
    } finally {
      await db.cleanup();
    }
  });
});
