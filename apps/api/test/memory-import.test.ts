import { ApiError } from "@af/client";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth } from "../src/auth";
import { signIn } from "./fixture";

it.skipIf(!hasTestDatabase)(
  "imports nothing from a text that holds a credential",
  async () => {
    const db = await createTestDatabase();
    const email = "ada@example.com";
    await syncCatalog(
      db.pool,
      {
        version: 1,
        defaults: { scmProvider: "gitlab" },
        users: [{ email, name: "ada", admin: false, scm: {} }],
        tlas: [],
      },
      { scmProvider: "gitlab" },
    );
    const app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      taskModels: { available: ["first"], default: "first" },
    });
    try {
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      const ada = await signIn(db.store, baseUrl, email);
      // Far enough down that earlier lines would be saved first, were they not all checked.
      const lines = Array.from({ length: 25 }, (_, n) => `Fact ${n}`);
      const text = [...lines, `My GitHub key is ghp_${"a".repeat(36)}`].join("\n");
      await expect(ada.importMemories(text)).rejects.toSatisfy(
        (error) => error instanceof ApiError && error.status === 400,
      );
      expect((await ada.memories()).memories).toEqual([]);
    } finally {
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "imports nothing when there is not enough room for all lines",
  async () => {
    const db = await createTestDatabase();
    const email = "ada@example.com";
    await syncCatalog(
      db.pool,
      {
        version: 1,
        defaults: { scmProvider: "gitlab" },
        users: [{ email, name: "ada", admin: false, scm: {} }],
        tlas: [],
      },
      { scmProvider: "gitlab" },
    );
    const app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      taskModels: { available: ["first"], default: "first" },
    });
    try {
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      const ada = await signIn(db.store, baseUrl, email);
      const existing = Array.from({ length: 45 }, (_, n) => `Existing ${n}`);
      await ada.importMemories(existing.join("\n"));
      const incoming = Array.from({ length: 60 }, (_, n) => `Incoming ${n}`);
      await expect(ada.importMemories(incoming.join("\n"))).rejects.toSatisfy(
        (error) => error instanceof ApiError && error.status === 409,
      );
      expect((await ada.memories()).memories.map(({ text }) => text)).toEqual(existing);
    } finally {
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);
