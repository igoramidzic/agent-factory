import { ApiError } from "@af/client";
import { API_PREFIX, loadEnv, ROUTES } from "@af/core";
import { promptOf, ScriptedModel } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { startConversations } from "../src/conversations";
import { newPerson, serve, testDatabase, tokenFor } from "./fixture";

it.skipIf(!hasTestDatabase)(
  "keeps what the agent writes, version by version, for the chat's requester alone",
  async () => {
    const db = await testDatabase();
    const env = loadEnv({ AF_AVAILABLE_MODELS: "first", AF_DEFAULT_MODEL: "first" });
    const baseUrl = await serve(db.store, {
      taskModels: { available: env.AF_AVAILABLE_MODELS, default: "first" },
    });
    const ada = await newPerson(db.store, baseUrl, "Ada");
    const eve = await newPerson(db.store, baseUrl, "Eve");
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
    onTestFinished(await startConversations(db.store, models, env, warn));
    const settled = (id: string, turns: number) =>
      vi.waitFor(
        async () => expect(await ada.getTask(id)).toMatchObject({ status: "completed", turns }),
        { timeout: 20000, interval: 100 },
      );
    const chat = await ada.createConversation({
      prompt: "Write a plan",
      requestId: crypto.randomUUID(),
    });
    await settled(chat.id, 1);
    const [plan, ...others] = await ada.documents(chat.id);
    expect(plan).toMatchObject({ name: "plan.md", title: "Plan", version: 1, characters: 20 });
    expect(others).toEqual([]);

    await ada.sendMessage(chat.id, { text: "Rename it" });
    await settled(chat.id, 2);
    expect(warn).not.toHaveBeenCalled();
    // The next turn is told what the chat already has.
    expect(promptOf(models.requests.at(-1)!)).toContain('"name":"plan.md"');
    expect(await ada.document(chat.id, plan!.id)).toMatchObject({
      version: 2,
      content: "# Pilot\n\nThree steps.",
      versions: [{ version: 1 }, { version: 2 }],
    });
    expect((await ada.document(chat.id, plan!.id, 1)).content).toContain("# Plan");
    const { events } = await ada.listEvents(chat.id, { limit: 200 });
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
    await expect(eve.documents(chat.id)).rejects.toSatisfy(missing);
    await expect(eve.document(chat.id, id)).rejects.toSatisfy(missing);
    await expect(ada.document(chat.id, id, 9)).rejects.toSatisfy(missing);
    await expect(ada.document(chat.id, crypto.randomUUID())).rejects.toSatisfy(missing);

    const chatOf = { id: chat.id, archived: false };
    const { artifacts, nextCursor } = await ada.artifacts({ limit: 1 });
    expect(artifacts).toMatchObject([{ id, name, title, version: 2, chat: chatOf }]);
    expect(nextCursor).toBeNull();
    expect(await ada.artifact(id)).toEqual(artifacts[0]);
    expect((await ada.artifacts({ kind: "html" })).artifacts).toEqual([]);
    const cursor = `2026-01-01T00:00:00.000000Z|${id}`;
    expect((await ada.artifacts({ cursor, search: "plan" })).artifacts).toEqual([]);
    await expect(ada.artifacts({ cursor: "tomorrow" })).rejects.toMatchObject({
      status: 400,
    });
    expect((await eve.artifacts()).artifacts).toEqual([]);
    await expect(eve.artifact(id)).rejects.toSatisfy(missing);
    const response = await fetch(baseUrl + API_PREFIX + ROUTES.document(chat.id, id), {
      headers: { authorization: "Bearer " + (await tokenFor(db.store, "ada@example.com")) },
    });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  },
  30000,
);
