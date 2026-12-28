import { ApiError, createClient } from "@af/client";
import { API_PREFIX, loadEnv, ROUTES, type FactoryConfig } from "@af/core";
import { promptOf, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";

const catalog: FactoryConfig = {
  version: 1,
  defaults: { scmProvider: "gitlab" },
  users: ["ada", "eve"].map((name) => ({
    email: name + "@example.com",
    name,
    admin: false,
    scm: {},
  })),
  tlas: [],
};

it.skipIf(!hasTestDatabase)(
  "keeps what the agent writes, version by version, for the chat's requester alone",
  async () => {
    const db = await createTestDatabase();
    await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
    const env = loadEnv({ AF_AVAILABLE_MODELS: "first", AF_DEFAULT_MODEL: "first" });
    const app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      taskModels: { available: env.AF_AVAILABLE_MODELS, default: "first" },
    });
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const clients = await Promise.all(
      ["ada", "eve"].map(async (name) => {
        const user = await db.store.findUserByEmail(name + "@example.com");
        const token = generateToken();
        await db.store.createApiToken({
          userId: user!.id,
          name: "test",
          tokenHash: hashToken(token),
        });
        return { token, client: createClient({ baseUrl, token }) };
      }),
    );
    const [ada, eve] = clients as [(typeof clients)[0], (typeof clients)[0]];
    const models = new ScriptedModel((_, request) =>
      promptOf(request).includes("Rename it")
        ? [
            [
              {
                tool: "edit_document",
                input: {
                  name: "plan.md",
                  edits: [{ old_text: "# Plan", new_text: "# Pilot" }],
                },
              },
            ],
            [{ text: "Renamed." }],
          ]
        : [
            [
              {
                tool: "write_document",
                input: { name: "plan.md", title: "Plan", content: "# Plan\n\nThree steps." },
              },
            ],
            [{ text: "The plan is ready." }],
          ],
    );
    const warn = vi.fn();
    const stop = await startConversations(db.store, models, env, warn);
    const settled = (id: string, turns: number) =>
      vi.waitFor(
        async () =>
          expect(await ada.client.getTask(id)).toMatchObject({ status: "completed", turns }),
        { timeout: 20000, interval: 100 },
      );
    try {
      const chat = await ada.client.createConversation({
        prompt: "Write a plan",
        requestId: crypto.randomUUID(),
      });
      await settled(chat.id, 1);
      const [plan, ...others] = await ada.client.documents(chat.id);
      expect(plan).toMatchObject({ name: "plan.md", title: "Plan", version: 1, characters: 20 });
      expect(others).toEqual([]);

      await ada.client.sendMessage(chat.id, { text: "Rename it" });
      await settled(chat.id, 2);
      expect(warn).not.toHaveBeenCalled();
      // The next turn is told what the chat already has.
      expect(promptOf(models.requests.at(-1)!)).toContain('"name":"plan.md"');
      expect(await ada.client.document(chat.id, plan!.id)).toMatchObject({
        version: 2,
        content: "# Pilot\n\nThree steps.",
        versions: [{ version: 1 }, { version: 2 }],
      });
      expect((await ada.client.document(chat.id, plan!.id, 1)).content).toContain("# Plan");
      const { events } = await ada.client.listEvents(chat.id, { limit: 200 });
      const { id, name, title } = plan!;
      expect(
        events.flatMap((event) =>
          event.type === "agent.tool" && event.payload.phase === "finished" ? [event.payload] : [],
        ),
      ).toMatchObject([
        { tool: "write_document", isError: false, document: { id, name, title, version: 1 } },
        { tool: "edit_document", isError: false, document: { id, name, title, version: 2 } },
      ]);

      const missing = (error: unknown) => error instanceof ApiError && error.status === 404;
      await expect(eve.client.documents(chat.id)).rejects.toSatisfy(missing);
      await expect(eve.client.document(chat.id, id)).rejects.toSatisfy(missing);
      await expect(ada.client.document(chat.id, id, 9)).rejects.toSatisfy(missing);
      await expect(ada.client.document(chat.id, crypto.randomUUID())).rejects.toSatisfy(missing);

      const chatOf = { id: chat.id, archived: false };
      const { artifacts, nextCursor } = await ada.client.artifacts({ limit: 1 });
      expect(artifacts).toMatchObject([{ id, name, title, version: 2, chat: chatOf }]);
      expect(nextCursor).toBeNull();
      expect(await ada.client.artifact(id)).toEqual(artifacts[0]);
      expect((await ada.client.artifacts({ kind: "html" })).artifacts).toEqual([]);
      const cursor = `2026-01-01T00:00:00.000000Z|${id}`;
      expect((await ada.client.artifacts({ cursor, search: "plan" })).artifacts).toEqual([]);
      await expect(ada.client.artifacts({ cursor: "tomorrow" })).rejects.toMatchObject({
        status: 400,
      });
      expect((await eve.client.artifacts()).artifacts).toEqual([]);
      await expect(eve.client.artifact(id)).rejects.toSatisfy(missing);
      const response = await fetch(baseUrl + API_PREFIX + ROUTES.document(chat.id, id), {
        headers: { authorization: "Bearer " + ada.token },
      });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    } finally {
      await stop();
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);
