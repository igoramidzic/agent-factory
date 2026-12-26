import { createClient, listAllEvents } from "@af/client/browser";
import { loadEnv, mentionsJira } from "@af/core";
import { promptOf, ScriptedModel, type ScriptedRequest } from "@af/core/testing";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { migrate } from "@af/db";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";

/** What the app tells the agent that it proposed. */
function openProposals(request: ScriptedRequest) {
  const line = promptOf(request)
    .split("\n")
    .find((text) => text.startsWith('[{"label"'));
  return JSON.parse(line ?? "[]") as { label: string; text: string; status: string }[];
}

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
  "offers Jira in every message, and changes Jira once for the original owner and connection",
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
      status: vi.fn(async () => ({ id: "jira" as const, configured: true, connected: true })),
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
      "DROP TABLE plugin_actions; DELETE FROM schema_migrations WHERE version IN ('0039_plugin_actions','0050_replies_after_push','0052_carried_out_proposals')",
    );
    expect(await migrate(pool)).toEqual([
      "0039_plugin_actions",
      "0050_replies_after_push",
      "0052_carried_out_proposals",
    ]);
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
    /** The comments that a turn adds, step by step. */
    let adds: string[][] = [];
    const models = new ScriptedModel((run, request) => {
      if (request.system.includes("Return exactly GO")) return [[{ text: "GO" }]];
      if (run === 1)
        return [
          [{ tool: "jira_issue", input: { issue: "DEV-1" } }],
          ["first", "second", "uncertain", "rejected"].map((body) => ({
            tool: "jira_propose_comment",
            input: { issue: "DEV-1", body },
          })),
          [{ text: "Review these comments." }],
        ];
      // Labels are only good for one turn, and the agent reads them there.
      const label = (body: string) =>
        openProposals(request).find(({ text }) => text.endsWith("> " + body))!.label;
      return [
        ...adds.map((step) =>
          step.map((body) => ({ tool: "carry_out", input: { proposal: label(body) } })),
        ),
        [{ text: "So." }],
      ];
    });
    const warn = vi.fn();
    const stop = await startConversations(store, models, loadEnv({ AF_PROFILE: "local" }), warn, {
      jira: plugins,
    });
    onTestFinished(stop);
    async function wait() {
      await vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("completed"), {
        timeout: 8000,
      });
    }
    await wait();
    const events = await listAllEvents(owner, id);
    const answer = events.findLast((e) => e.type === "task.completed")!.payload;
    expect(answer.summary).toMatch(/^Review these comments\.\n\nI’d add this comment to DEV-1:/);
    for (const body of ["first", "second", "uncertain", "rejected"])
      expect(answer.summary).toContain("I’d add this comment to DEV-1:\n\n> " + body);
    expect(answer.proposalOffer).toEqual({
      label: "Do it now",
      message: "Make these changes in Jira.",
    });
    const actions = await owner.pluginActions(id);
    expect(actions).toHaveLength(4);
    expect(JSON.stringify(models.requests)).toContain("Details from Jira");
    expect(jira).toHaveBeenCalledTimes(1);
    await expect(other.pluginActions(id)).rejects.toMatchObject({ status: 404 });

    const ask = async (text: string, ...steps: string[][]) => {
      adds = steps;
      const { turns } = await owner.getTask(id);
      await owner.sendMessage(id, {
        text,
        requestId: crypto.randomUUID(),
        turn: { intent: "ask" },
      });
      await vi.waitFor(async () => expect((await owner.getTask(id)).turns).toBe(turns + 1));
      await wait();
      return JSON.stringify(models.requests.at(-1)!.messages);
    };
    // First without a connection, then with another one than the comments were written for.
    plugins.access.mockResolvedValueOnce(null);
    plugins.access.mockResolvedValueOnce({ ...access, connectionId: crypto.randomUUID() });
    const told = await ask("Add the first", ["first"], ["first"], ["first", "first"], ["first"]);
    expect(told).toContain("Jira is not connected. They can connect it");
    expect(told).toContain("can no longer be done as it was proposed");
    expect(told).toContain(`Done. It is at ${site}/browse/DEV-1`);
    expect(told).toContain("This was carried out already. Done.");
    expect(jira).toHaveBeenCalledTimes(2);
    expect(jira.mock.calls.at(-1)?.[1]?.body).toContain("first");

    const outcomes = await ask("Now the others", ["rejected"], ["uncertain"], ["uncertain"]);
    expect(outcomes).toContain("Refused. Nothing was changed there.");
    expect(outcomes).toContain("may or may not have arrived");
    expect(jira).toHaveBeenCalledTimes(4);
    const states: Record<string, string> = {};
    for (const { write, status } of await owner.pluginActions(id))
      if (write.action === "comment") states[write.body] = status;
    expect(states).toEqual({
      ...{ first: "completed", second: "pending" },
      ...{ uncertain: "uncertain", rejected: "rejected" },
    });
    expect(JSON.stringify({ events, actions, states, requests: models.requests })).not.toMatch(
      /private-grant|connectionId/,
    );

    await ask("explain @jira.ts");
    // The comment that nobody asked for yet is still open. What was sent long ago is not listed.
    expect(openProposals(models.requests.at(-1)!).map(({ status }) => status)).toEqual(
      expect.arrayContaining([
        "open",
        expect.stringContaining("carried this out already") as string,
      ]),
    );
    // It can turn to Jira in any message. Beside that, sub-agents, documents and memory are all
    // a chat without a repository has.
    const tools = models.requests.at(-1)!.tools;
    expect(tools).toContainEqual({ name: "jira_issue" });
    expect(tools.filter(({ name }) => !name.startsWith("jira_"))).toEqual([
      { name: "spawn_agent" },
      { name: "message_agent" },
      { name: "write_document" },
      { name: "edit_document" },
      { name: "read_document" },
      { name: "update_checklist" },
      { name: "update_memory" },
      { name: "carry_out" },
    ]);
    plugins.status.mockResolvedValueOnce({ id: "jira", configured: true, connected: false });
    await owner.sendMessage(id, {
      text: "@Jira again",
      requestId: crypto.randomUUID(),
      turn: { intent: "ask" },
    });
    await wait();
    expect(models.requests.at(-1)?.system).toContain("connect it in Settings > Plugins > Jira");
    expect(jira).toHaveBeenCalledTimes(4);
    expect(warn).not.toHaveBeenCalled();
  },
);
