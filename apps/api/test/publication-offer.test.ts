import { createClient, listAllEvents } from "@af/client/browser";
import { loadEnv, type ExecutionUpdate } from "@af/core";
import { publicationOfferSchema } from "@af/core/api-contract";
import { createGitFixture, ScriptedModel, promptOf } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

it.skipIf(!hasTestDatabase)(
  "offers the saved draft for publication only once it exists, and drops a stale offer",
  async () => {
    const db = await createTestDatabase();
    const { store, pool } = db;
    const fixture = await createGitFixture({ "auth.ts": "export const valid = false;\n" });
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: "false",
      AF_GITLAB_ENABLED: "false",
    });
    const repositories = conversationRepositories(store, env);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      chat: { shell: true, unisolated: false, web: true, autoPublish: true, publishes: [] },
      privateRepositories: repositories,
      storeDraft: store.taskDraft.bind(store),
      citedDraft: store.citedDraft.bind(store),
    });
    let stop: (() => Promise<void>) | undefined;
    const requestId = () => crypto.randomUUID();
    try {
      await syncCatalog(
        pool,
        {
          version: 1,
          defaults: { scmProvider: "git" },
          users: [{ name: "one", email: "one@example.com", admin: false, scm: {} }],
          tlas: [
            {
              key: "DEV",
              name: "Dev",
              description: "",
              members: ["one@example.com"],
              submission: "any-user",
              repos: [
                {
                  name: "sample",
                  slug: fixture.path,
                  aliases: [],
                  description: "",
                  readOnly: false,
                },
              ],
            },
          ],
        },
        { scmProvider: "git" },
      );
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      const token = generateToken();
      const user = (await store.findUserByEmail("one@example.com"))!;
      await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name: "one" });
      const owner = createClient({ token, baseUrl });

      const edit = { action: "replace", path: "auth.ts", old_text: "valid", new_text: "isValid" };
      const offer = (message: string) => ({
        tool: "offer_publication",
        input: { message, title: "Rename the auth flag", body: "Renames the flag. Tests pass." },
      });
      const models = new ScriptedModel((_, __, r) => {
        const prompt = promptOf(r);
        // The intent check starts a new scripted run. The edit receipt then
        // resumes it with a tool result, so the offer follows the decision.
        if (r.system.startsWith("Classify user intent"))
          return [
            [{ text: "EDIT" }],
            [offer("Ping @maintainers about the auth flag")],
            [offer("Rename the auth flag")],
            [{ text: "Renamed the flag. Ready to publish." }],
          ];
        if (prompt.endsWith("Implement"))
          return [[{ tool: "edit_files", input: { edits: [edit] } }]];
        return [[{ text: "Look at auth.ts:1" }]];
      });
      const id = (
        await owner.createConversation({
          prompt: "Where",
          repo: "sample",
          baseBranch: "main",
          requestId: requestId(),
        })
      ).id;
      const wait = async () =>
        vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("completed"), {
          timeout: 6000,
        });
      const completed = async () =>
        (await listAllEvents(owner, id)).findLast((e) => e.type === "task.completed")!;
      stop = await startConversations(store, models, env, vi.fn(), repositories);
      await wait();
      // With nothing saved there is nothing to offer: no tool, no offer.
      expect(models.requests.at(-1)!.tools.map((t) => t.name)).not.toContain("offer_publication");
      expect((await completed()).payload.publicationOffer).toBeUndefined();

      await owner.sendMessage(id, { text: "Implement", requestId: requestId() });
      const worker = requestId();
      const work = await vi.waitFor(
        async () => {
          const c = (await store.claimWork(worker, 30000, { max: 1, perUser: 1 }))?.execution;
          if (!c) throw Error("Waiting for the edit");
          return c;
        },
        { timeout: 5000 },
      );
      const update = (change: ExecutionUpdate) =>
        store.executionUpdate(id, worker, work.lease, change);
      for (const phase of ["checkout", "setup"] as const)
        expect(await update({ phase })).toBe("ok");
      expect(await update({ phase: "running", actualSha: fixture.head })).toBe("ok");
      expect(
        await update({
          phase: "finish",
          captured: work.proposal?.digest,
          result: {
            durationMs: 1,
            exitCode: 0,
            truncated: false,
            warm: false,
            actualSha: fixture.head,
            timing: {},
            stdout: "",
            stderr: "",
          },
        }),
      ).toBe("ok");
      await wait();
      const current = (await owner.taskChanges(id)).draft!.current!;
      const answer = await completed();
      expect(answer.payload.publicationOffer).toEqual({
        revision: current.id,
        digest: current.digest,
        message: "Rename the auth flag",
        request: { title: "Rename the auth flag", body: "Renames the flag. Tests pass." },
      });
      // The mention was refused back to the model, and only the corrected text was kept.
      const results = JSON.stringify(models.requests.at(-1)!.messages);
      expect(results).toContain("Remove credentials, hidden characters, @mentions");
      expect(models.requests.at(-1)!.system).toContain("call offer_publication");

      // An offer for anything but the draft the turn leaves current is dropped.
      await stop();
      stop = undefined;
      await owner.sendMessage(id, { text: "Where", requestId: requestId() });
      const claimed = (await store.claimConversation("conversation:offer-test", 30000, 1))!;
      expect(claimed.id).toBe(id);
      const through = (await listAllEvents(owner, id)).findLast(
        (e) => e.type === "user.message",
      )!.seq;
      expect(
        await store.writeConversation(id, "conversation:offer-test", {
          kind: "complete",
          through,
          text: "Done",
          messages: [
            { role: "user", content: "Where" },
            { role: "assistant", content: "Done" },
          ],
          usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
          publicationOffer: {
            ...publicationOfferSchema.parse(answer.payload.publicationOffer),
            revision: crypto.randomUUID(),
          },
        }),
      ).toBe(true);
      const last = await completed();
      expect(last.seq).toBeGreaterThan(answer.seq);
      expect(last.payload.publicationOffer).toBeUndefined();

      // The requester asked for the request in the message this turn answered.
      const finish = async (
        text: string,
        during?: () => Promise<unknown>,
        message = "Rename the auth flag",
      ) => {
        await owner.sendMessage(id, { text, requestId: requestId() });
        expect((await store.claimConversation("conversation:offer-test", 30000, 1))!.id).toBe(id);
        const seen = (await listAllEvents(owner, id)).findLast(
          (e) => e.type === "user.message",
        )!.seq;
        await during?.();
        expect(
          await store.writeConversation(id, "conversation:offer-test", {
            kind: "complete",
            through: seen,
            text: "Opening the request.",
            messages: [
              { role: "user", content: text },
              { role: "assistant", content: "Opening the request." },
            ],
            usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
            publicationOffer: {
              ...publicationOfferSchema.parse(answer.payload.publicationOffer),
              message,
            },
            publish: true,
          }),
        ).toBe(true);
        return completed();
      };
      // A message sent while it worked may have changed that: the button is offered instead.
      const interrupted = await finish("Publish it", () =>
        owner.sendMessage(id, { text: "Wait", requestId: requestId() }),
      );
      expect(interrupted.payload.publicationOffer).toMatchObject({ revision: current.id });
      expect((await owner.taskChanges(id)).draft!.publication).toBeUndefined();
      expect((await store.claimConversation("conversation:offer-test", 30000, 1))!.id).toBe(id);
      const waited = (await listAllEvents(owner, id)).findLast(
        (e) => e.type === "user.message",
      )!.seq;
      await store.writeConversation(id, "conversation:offer-test", {
        kind: "complete",
        through: waited,
        text: "Waiting.",
        messages: [{ role: "assistant", content: "Waiting." }],
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      });

      // Public text the code host would refuse starts nothing. The answer and the button stand.
      const refused = await finish("Publish it", undefined, "Ping @maintainers");
      expect(refused.payload).toMatchObject({
        summary: "Opening the request.",
        publicationOffer: { message: "Ping @maintainers" },
      });
      expect((await owner.taskChanges(id)).draft!.publication).toBeUndefined();

      const started = await finish("Publish it", () =>
        store.writeConversation(id, "conversation:offer-test", {
          kind: "note",
          text: "The tests pass, so I am opening the request.",
        }),
      );
      // What it said along the way is kept apart from the answer's own text.
      expect(
        (await listAllEvents(owner, id)).findLast((e) => e.type === "agent.message")!.payload,
      ).toMatchObject({ note: true, text: "The tests pass, so I am opening the request." });
      // Publication is under way, so there is no button to press.
      expect(started.payload.publicationOffer).toBeUndefined();
      expect((await owner.taskChanges(id)).draft!.publication).toMatchObject({
        revision: current.id,
        phase: "preparing",
      });
    } finally {
      await stop?.();
      await app.close();
      await db.cleanup();
      await fixture.cleanup();
    }
  },
  40000,
);
