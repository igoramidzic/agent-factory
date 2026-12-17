import { setTimeout as wait } from "node:timers/promises";
import { createClient } from "@af/client";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";

it.skipIf(!hasTestDatabase)(
  "shares a single projection across 100 streams and does no database work on idle pings",
  async () => {
    const db = await createTestDatabase();
    const app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      tasksVisibleToEveryone: true,
      pingIntervalMs: 50,
    });
    const abort = new AbortController();
    try {
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      const users = await Promise.all(
        Array.from({ length: 100 }, async (_, i) => {
          const user = await db.store.upsertUser({
            email: `viewer${i}@example.com`,
            displayName: `Viewer ${i}`,
            isAdmin: false,
            scmLogins: {},
          });
          const token = generateToken();
          await db.store.createApiToken({
            userId: user.id,
            name: "stream",
            tokenHash: hashToken(token),
          });
          const client = createClient({ baseUrl, token });
          const feed = client.streamTaskUpdates(abort.signal)[Symbol.asyncIterator]();
          expect((await feed.next()).value).toEqual({ kind: "sync" });
          return { user, feed };
        }),
      );
      const reads = vi.spyOn(db.pool, "query");
      await wait(200);
      expect(reads).not.toHaveBeenCalled();
      const projections = vi.spyOn(db.store, "listTasksById");
      const task = await db.store.createTask({
        requesterId: users[0]!.user.id,
        prompt: "live",
        title: "live",
        options: {},
      });
      await Promise.all(
        users.map(async ({ feed }, i) => {
          expect((await feed.next()).value).toMatchObject({
            kind: "upsert",
            task: { id: task.id, mine: i === 0 },
          });
        }),
      );
      expect(projections).toHaveBeenCalledTimes(1);
      reads.mockClear();
      await wait(200);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      abort.abort();
      vi.restoreAllMocks();
      await app.close();
      await db.cleanup();
    }
  },
  15000,
);
