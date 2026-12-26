import { createClient } from "@af/client/browser";
import { createSecretBox, loadEnv } from "@af/core";
import { promptOf, ScriptedModel, type ScriptedTurn } from "@af/core/testing";
import { PgPluginConnections } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { configureJira } from "../src/plugins";

it.skipIf(!hasTestDatabase)(
  "connects the signed-in user to the same CODI board, from a chat read to the changes they asked for and disconnect",
  async ({ onTestFinished }) => {
    const db = await createTestDatabase();
    const { pool, store } = db;
    onTestFinished(() => db.cleanup());
    const credentials = {
      AF_JIRA_CLIENT_ID: "cloud-client",
      AF_JIRA_CLIENT_SECRET: "cloud-secret",
      AF_JIRA_REDIRECT_URI: "https://example.test/v1/plugins/jira/callback",
    };
    const env = loadEnv({ AF_JIRA_PLUGIN_MODE: "demo", ...credentials });
    const secrets = createSecretBox("integration-test");
    const { board, plugin } = configureJira(env, pool, secrets);
    const auth = createTokenAuth(store);
    const app = await buildApp({ store, auth, jiraDemo: board!, plugins: { jira: plugin } });
    onTestFinished(() => app.close());
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    async function account(name: string) {
      const user = await store.upsertUser({
        email: name + "@example.test",
        displayName: name,
        isAdmin: false,
        scmLogins: {},
      });
      const token = generateToken();
      await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name });
      return { user, client: createClient({ token, baseUrl, fetch }) };
    }
    const { user, client } = await account("Tester");
    const other = await account("Teammate");
    // The mode can change while real credentials and authorizations are still present.
    const cloud = configureJira(loadEnv(credentials), pool, secrets);
    const grants = new PgPluginConnections(pool, "jira");
    const state = crypto.randomUUID();
    const connectionId = crypto.randomUUID();
    await grants.begin(user.id, state);
    await grants.claim(state, connectionId);
    const sealed = secrets.seal(
      JSON.stringify({
        plugin: "jira",
        clientId: credentials.AF_JIRA_CLIENT_ID,
        userId: user.id,
        connectionId,
        site: "https://example.atlassian.net",
        cloudId: "example",
        accessToken: "real-site-token",
        refreshToken: "refresh",
        expiresAt: Date.now() + 3600000,
      }),
    );
    await grants.finish(user.id, connectionId, sealed);
    expect(await cloud.plugin!.status(user.id)).toMatchObject({ connected: true });
    expect(cloud.board).toBeUndefined();
    const outbound = vi.fn<typeof fetch>().mockRejectedValue(Error("unexpected external request"));
    vi.stubGlobal("fetch", outbound);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const status = { id: "jira", configured: true, demo: true, connected: false };
    expect(await client.plugins()).toEqual({ plugins: [status] });
    expect((await app.inject("/v1/plugins/jira/callback?code=unused")).statusCode).toBe(404);
    expect(await client.connectPlugin("jira")).toEqual({ demo: true });
    expect(await client.plugins()).toEqual({ plugins: [{ ...status, connected: true }] });
    expect(await other.client.plugins()).toEqual({ plugins: [status] });
    const restarted = configureJira(env, pool);
    expect(await restarted.plugin!.status(user.id)).toMatchObject({ connected: true });

    const issue = (await client.jiraBoard()).issues.find((row) => row.id === 101)!;
    await other.client.changeJira({
      action: "update",
      id: issue.id,
      revision: issue.revision,
      fields: { summary: "Edited from the shared board" },
    });
    const body = "Please check the demo from chat.";
    const proposing: ScriptedTurn[] = [
      [{ tool: "jira_issue", input: { issue: "CODI-101" } }],
      [
        { tool: "jira_propose_comment", input: { issue: "CODI-101", body } },
        {
          tool: "jira_propose_create",
          input: { project: "CODI", issueType: "Task", summary: "Created from chat" },
        },
        { tool: "jira_propose_update", input: { issue: "CODI-101", summary: "Stale proposal" } },
      ],
      [{ text: "Review the proposed changes." }],
    ];
    /** What the agent carries out next, by what it proposed. */
    let doing: string | undefined;
    const models = new ScriptedModel((_, __, request) => {
      if (request.system.includes("Return exactly GO")) return [[{ text: "GO" }]];
      if (!doing) return proposing;
      const line = promptOf(request)
        .split("\n")
        .find((text) => text.startsWith('[{"label"'))!;
      const open = JSON.parse(line) as { label: string; text: string }[];
      const proposal = open.find(({ text }) => text.includes(doing!))!.label;
      return [[{ tool: "carry_out", input: { proposal } }], [{ text: "So." }]];
    });
    const warn = vi.fn();
    const stop = await startConversations(
      store,
      models,
      env,
      warn,
      undefined,
      undefined,
      undefined,
      undefined,
      plugin,
    );
    onTestFinished(stop);
    const { id } = await client.createConversation({
      prompt: "@Jira Read CODI-101, draft a comment, create a task and update its summary.",
      requestId: crypto.randomUUID(),
    });
    await vi.waitFor(async () => expect((await client.getTask(id)).status).toBe("completed"), {
      timeout: 8000,
    });
    expect(models.requests[0]?.system).toContain("shared Jira demo board");
    expect(JSON.stringify(models.requests)).toContain("Edited from the shared board");
    expect(JSON.stringify(models.requests)).not.toMatch(
      /real-site-token|cloud-secret|connectionId/,
    );
    const actions = await client.pluginActions(id);
    expect(actions).toHaveLength(3);
    expect(actions.every((a) => a.site === "demo" && a.status === "pending")).toBe(true);
    const carryOut = async (what: string) => {
      doing = what;
      const { turns } = await client.getTask(id);
      await client.sendMessage(id, { text: "Do it", requestId: crypto.randomUUID() });
      await vi.waitFor(
        async () =>
          expect(await client.getTask(id)).toMatchObject({ status: "completed", turns: turns + 1 }),
        { timeout: 8000 },
      );
      return JSON.stringify(models.requests.at(-1)!.messages);
    };
    expect((await client.jiraBoard()).comments).toHaveLength(0);
    expect(await carryOut(body)).toContain("Done. It is at /jira?issue=101");
    await carryOut("Created from chat");
    const updated = await other.client.jiraBoard();
    expect(updated.comments).toMatchObject([
      { issueId: 101, author: user.id, body, bot: false, task: null },
    ]);
    const newIssue = updated.issues.find((row) => row.summary === "Created from chat")!;
    expect(newIssue.reporter).toBe(user.id);
    expect(
      (await client.pluginActions(id)).find(({ write }) => write.action === "create"),
    ).toMatchObject({
      status: "completed",
      result: { key: "CODI-" + newIssue.id, url: "/jira?issue=" + newIssue.id },
    });
    await client.disconnectPlugin("jira");
    expect(await client.plugins()).toEqual({ plugins: [status] });
    expect(await restarted.plugin!.access(user.id)).toBeNull();
    expect(await carryOut("Stale proposal")).toContain("Jira is not connected");
    // Connected again, it is not the connection that the change was proposed for.
    await client.connectPlugin("jira");
    expect(await carryOut("Stale proposal")).toContain("can no longer be done as it was proposed");
    expect(JSON.stringify(await client.jiraBoard())).not.toContain("Stale proposal");
    expect(await grants.read(user.id)).toEqual(sealed);
    expect(outbound).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  },
);
