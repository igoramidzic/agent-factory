import { createClient, listAllEvents } from "@af/client/browser";
import { loadEnv, mentionsJira } from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { migrate } from "@af/db";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";

it("only recognizes stand-alone Jira mentions", () => {
  for (const text of [
    "@Jira",
    "look up @jira, please",
    "(@JIRA)",
    "@jira: test",
    "@Jira.",
    "abc@[Jira]xyz",
    'Check @"notes @Jira file.md" with @Jira DEV-1',
  ])
    expect(mentionsJira(text)).toBe(true);
  for (const text of [
    "me@jira",
    "@jira.ts",
    "@jira/foo",
    "@jira-cloud",
    "@jira2",
    '@"Jira"',
    'Check @"notes @Jira file.md"',
  ])
    expect(mentionsJira(text)).toBe(false);
});

it.skipIf(!hasTestDatabase)(
  "scopes Jira tools to a turn and consumes approved writes once for the original owner and connection",
  async ({ onTestFinished }) => {
    const db = await createTestDatabase();
    const { store, pool } = db;
    const site = "https://demo.atlassian.net";
    const access = {
      site,
      cloudId: "cloud",
      connectionId: crypto.randomUUID(),
      accessToken: "private-grant",
    };
    const plugins = {
      access: vi.fn<() => Promise<typeof access | null>>().mockResolvedValue(access),
      connect: vi.fn(),
      callback: vi.fn(),
      disconnect: vi.fn(),
      status: vi.fn(),
    };
    const app = await buildApp({ store, plugins: { jira: plugins }, auth: createTokenAuth(store) });
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    onTestFinished(async () => {
      vi.unstubAllGlobals();
      await app.close();
      await db.cleanup();
    });
    async function client(name: string) {
      const user = await store.upsertUser({
        email: name + "@example.test",
        displayName: name,
        isAdmin: true,
        scmLogins: {},
      });
      const token = generateToken();
      await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name });
      return createClient({ token, baseUrl, fetch });
    }
    const owner = await client("Owner");
    const other = await client("Other");
    const { id } = await owner.createConversation({
      prompt: "@jira read DEV-1 and draft comments",
      requestId: crypto.randomUUID(),
    });
    await pool.query(
      "DROP TABLE plugin_actions; DELETE FROM schema_migrations WHERE version IN ('0039_plugin_actions','0050_replies_after_push')",
    );
    expect(await migrate(pool)).toEqual(["0039_plugin_actions", "0050_replies_after_push"]);
    const jira = vi.fn<typeof fetch>(async (url, init) => {
      if (typeof url !== "string" || !url.startsWith("https://api.atlassian.com/ex/jira/cloud/"))
        throw Error("Unexpected destination");
      if (init?.method === "GET")
        return Response.json({ key: "DEV-1", fields: { summary: "Details from Jira" } });
      if (typeof init?.body === "string" && init.body.includes("uncertain"))
        throw Error("connection interrupted");
      if (typeof init?.body === "string" && init.body.includes("rejected"))
        return new Response(null, { status: 403 });
      return Response.json({ id: "123" });
    });
    vi.stubGlobal("fetch", jira);
    const models = new ScriptedModel((_, __, request) =>
      request.tools.some((t) => t.name === "jira_issue")
        ? [
            [{ tool: "jira_issue", input: { issue: "DEV-1" } }],
            ["first", "second", "uncertain", "stale", "rejected"].map((body) => ({
              tool: "jira_propose_comment",
              input: { issue: "DEV-1", body },
            })),
            [{ text: "Review these comments." }],
          ]
        : [[{ text: "No plugin." }]],
    );
    const warn = vi.fn();
    const stop = await startConversations(
      store,
      models,
      loadEnv({ AF_PROFILE: "local" }),
      warn,
      undefined,
      undefined,
      undefined,
      undefined,
      plugins,
    );
    onTestFinished(stop);
    async function wait() {
      await vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("completed"), {
        timeout: 8000,
      });
    }
    await wait();
    const events = await listAllEvents(owner, id);
    const ids = events.findLast((e) => e.type === "task.completed")?.payload.pluginActionIds;
    const actions = await owner.pluginActions(id);
    expect(actions).toHaveLength(5);
    expect(ids).toEqual(expect.arrayContaining(actions.map((a) => a.id)));
    expect(JSON.stringify(models.requests)).toContain("Details from Jira");
    expect(JSON.stringify({ events, actions, requests: models.requests })).not.toMatch(
      /private-grant|connectionId/,
    );
    expect(jira).toHaveBeenCalledTimes(1);
    function decision(body: string) {
      return {
        id: actions.find((a) => a.write.action === "comment" && a.write.body === body)!.id,
        decision: "confirm" as const,
      };
    }
    const first = decision("first");
    await expect(other.pluginActions(id)).rejects.toMatchObject({ status: 404 });
    await expect(other.decidePluginAction(id, first)).rejects.toMatchObject({ status: 404 });
    await expect(
      owner.decidePluginAction(id, { ...first, ...{ write: { body: "tamper" } } }),
    ).rejects.toMatchObject({ status: 400 });
    plugins.access.mockResolvedValueOnce(null);
    await expect(owner.decidePluginAction(id, first)).rejects.toMatchObject({ status: 409 });
    plugins.access.mockResolvedValueOnce({ ...access, connectionId: crypto.randomUUID() });
    await expect(owner.decidePluginAction(id, first)).rejects.toMatchObject({ status: 409 });
    const outcomes = await Promise.allSettled([
      owner.decidePluginAction(id, first),
      owner.decidePluginAction(id, first),
    ]);
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((o) => o.status === "rejected")).toMatchObject({
      reason: { status: 409 },
    });
    expect(jira).toHaveBeenCalledTimes(2);
    expect(jira.mock.calls.at(-1)?.[1]?.body).toContain("first");
    expect(
      await owner.decidePluginAction(id, { ...decision("second"), decision: "dismiss" }),
    ).toMatchObject({ status: "dismissed" });
    expect(await owner.decidePluginAction(id, decision("rejected"))).toMatchObject({
      status: "rejected",
    });
    expect(await owner.decidePluginAction(id, decision("uncertain"))).toMatchObject({
      status: "uncertain",
    });
    await expect(owner.decidePluginAction(id, decision("uncertain"))).rejects.toMatchObject({
      status: 409,
    });
    // The chat shows each one that was confirmed, once, and nothing for what was refused before.
    const said = async () =>
      (await listAllEvents(owner, id)).filter((e) => e.type === "draft.confirmed");
    expect((await said()).map((e) => e.payload)).toEqual(
      ["first", "rejected", "uncertain"].map((body) => ({
        pluginActionId: decision(body).id,
        text: "Add the comment to DEV-1.",
      })),
    );
    expect((await owner.getTask(id)).status).toBe("completed");
    await owner.sendMessage(id, {
      text: "explain @jira.ts",
      requestId: crypto.randomUUID(),
      turn: { intent: "ask" },
    });
    await wait();
    // The agent knows what became of them.
    const told = JSON.stringify(models.requests.at(-1)?.messages);
    expect(told.split("Add the comment to DEV-1.")).toHaveLength(4);
    expect(told).toContain(`it was accepted: ${site}/browse/DEV-1`);
    expect(told).toContain("Jira refused it");
    expect(told).toContain("not certain whether it reached Jira");
    // Sub-agents, documents and memory are all a chat without a repository has.
    expect(models.requests.at(-1)?.tools).toEqual([
      { name: "spawn_agent" },
      { name: "message_agent" },
      { name: "write_document" },
      { name: "edit_document" },
      { name: "read_document" },
      { name: "update_checklist" },
      { name: "update_memory" },
    ]);
    expect(await owner.pluginActions(id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: first.id,
          status: "completed",
          result: { key: "DEV-1", url: site + "/browse/DEV-1" },
        }),
        expect.objectContaining({ id: decision("stale").id, status: "expired" }),
      ]),
    );
    await expect(owner.decidePluginAction(id, decision("stale"))).rejects.toMatchObject({
      status: 409,
    });
    plugins.access.mockResolvedValueOnce(null);
    await owner.sendMessage(id, {
      text: "@Jira again",
      requestId: crypto.randomUUID(),
      turn: { intent: "ask" },
    });
    await wait();
    expect(models.requests.at(-1)?.system).toContain("Jira is disconnected");
    expect(jira).toHaveBeenCalledTimes(4);
    expect(warn).not.toHaveBeenCalled();
  },
);
