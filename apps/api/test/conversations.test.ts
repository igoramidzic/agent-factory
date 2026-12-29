import { listAllEvents, type AgentFactoryClient } from "@af/client/browser";
import { loadEnv } from "@af/core";
import { ScriptedModel, type ScriptedRequest, type ScriptedTurn } from "@af/core/testing";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth } from "../src/auth";
import type { ChatServices } from "../src/chat-turn";
import { startConversations } from "../src/conversations";
import { chatGitLab } from "../src/gitlab-requests";
import { jiraFor, signIn } from "./fixture";

const account = {
  userId: "ada",
  provider: "gitlab",
  subject: "7",
  login: "ada",
  credentials: null,
};

async function setUp(
  script: (run: number, request: ScriptedRequest) => ScriptedTurn[],
  services: ChatServices = {},
) {
  const db = await createTestDatabase();
  const { store } = db;
  onTestFinished(() => db.cleanup());
  const env = loadEnv({ AF_PROFILE: "local" });
  const app = await buildApp({ store, auth: createTokenAuth(store) });
  onTestFinished(() => app.close());
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const [email, displayName] = ["ada@example.test", "Ada"];
  await store.upsertUser({ email, displayName, isAdmin: false, scmLogins: {} });
  const client = await signIn(store, baseUrl, email);
  const models = new ScriptedModel(script);
  const warn = vi.fn();
  const start = async () => {
    onTestFinished(await startConversations(store, models, env, warn, services));
  };
  const ended = (id: string, status: string, turns = 1) =>
    vi.waitFor(async () => expect(await client.getTask(id)).toMatchObject({ status, turns }), {
      timeout: 8000,
    });
  const ask = async (prompt: string) =>
    (await client.createConversation({ prompt, requestId: crypto.randomUUID() })).id;
  return { db, client, models, warn, start, ended, ask };
}

/** The answers that showed as they were written. */
const streamed = async (client: AgentFactoryClient, id: string) =>
  (await listAllEvents(client, id))
    .flatMap((e) => (e.type === "agent.message" && !e.payload.note ? [e.payload.text] : []))
    .join("");

describe.skipIf(!hasTestDatabase)("a turn", () => {
  it("looks up a ticket in Jira without a mention, and leaves Jira alone otherwise", async () => {
    const jira = jiraFor(true);
    const { client, models, warn, start, ended, ask } = await setUp(
      (run) =>
        run === 1
          ? [
              [{ tool: "jira_issue", input: { issue: "CODY-120" } }],
              [{ text: "The export is broken." }],
            ]
          : [[{ text: "A sprint is two weeks." }]],
      { jira },
    );
    await start();
    const id = await ask("Show me details for CODY-120 in Jira");
    await ended(id, "completed");
    expect(JSON.stringify(models.requests[1])).toContain("Broken export");
    expect(jira.access).toHaveBeenCalled();
    // What rests on Jira is not shown before access to it was checked again.
    expect(await streamed(client, id)).toBe("");

    jira.access.mockClear();
    await client.sendMessage(id, { text: "Thanks, what is a sprint?" });
    await ended(id, "completed", 2);
    // It can still reach Jira, and no sign-in was renewed or checked for that.
    expect(models.requests.at(-1)!.tools).toContainEqual({ name: "jira_issue" });
    expect(jira.access).not.toHaveBeenCalled();
    expect(await streamed(client, id)).toBe("A sprint is two weeks.");
    expect(warn).not.toHaveBeenCalled();
  });

  it("answers what does not need Jira while the connection cannot be used", async () => {
    const jira = jiraFor(true);
    jira.access.mockRejectedValue(new Error("Atlassian is down"));
    const { client, models, warn, start, ended, ask } = await setUp(
      (run) =>
        run === 1
          ? [[{ text: "Hello." }]]
          : [[{ tool: "jira_issue", input: { issue: "CODY-120" } }], [{ text: "Jira is down." }]],
      { jira },
    );
    await start();
    const id = await ask("Hello");
    await ended(id, "completed");
    await client.sendMessage(id, { text: "Show me CODY-120" });
    await ended(id, "completed", 2);
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toContain("Jira is unavailable");
    expect(warn).not.toHaveBeenCalled();
  });

  it("says that Jira can be connected when it is not, and nothing where there is none", async () => {
    const jira = jiraFor(false);
    const { models, start, ended, ask } = await setUp(() => [[{ text: "Hm." }]], { jira });
    await start();
    await ended(await ask("Show me CODY-120"), "completed");
    expect(models.requests[0]!.system).toContain("Settings > Plugins > Jira");
    expect(models.requests[0]!.tools).not.toContainEqual({ name: "jira_issue" });
    expect(jira.access).not.toHaveBeenCalled();

    const without = await setUp(() => [[{ text: "Hm." }]]);
    await without.start();
    await without.ended(await without.ask("Hello"), "completed");
    expect(without.models.requests[0]!.system).not.toContain("Jira");
  });

  it("asks for GitLab until it is connected, and keeps what was asked", async () => {
    let token: string | null = null;
    const answers: string[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (...[url, init]: Parameters<typeof fetch>) => {
      if (typeof url !== "string" || !url.startsWith("https://code.test/")) return real(url, init);
      answers.push(new Headers(init?.headers).get("authorization")!);
      return Response.json({ data: { currentUser: { mergeRequests: mine } } });
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    const mine = { count: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
    const gitlab = chatGitLab(
      { getScmAccountForUser: async () => account, listReposForUser: async () => [] },
      // The deployment's own token must never stand in for theirs.
      loadEnv({
        AF_PROFILE: "local",
        AF_GITLAB_PLUGIN: "true",
        AF_GITLAB_ENABLED: "true",
        AF_SCM_GITLAB_URL: "https://code.test",
        GITLAB_TOKEN: "shared",
      }),
      async () => token,
    );
    const { client, models, start, ended, ask } = await setUp(
      (run) =>
        run === 1
          ? [[{ tool: "connect_gitlab", input: {} }], [{ text: "Connect it below." }]]
          : [
              [{ tool: "gitlab_merge_requests", input: { role: "author" } }],
              [{ text: "You have none." }],
            ],
      { gitlab },
    );
    await start();
    const request = "List my open merge requests";
    const id = await ask(request);
    await ended(id, "completed");
    const answer = (await listAllEvents(client, id)).findLast((e) => e.type === "task.completed");
    expect(answer?.payload).toMatchObject({ connect: "gitlab", continueRequest: request });

    expect(answers).toEqual([]);

    token = "theirs";
    await client.sendMessage(id, { text: "GitLab is connected now." });
    await ended(id, "completed", 2);
    expect(models.requests.at(-1)!.tools).not.toContainEqual({ name: "connect_gitlab" });
    expect(answers).toEqual(["Bearer theirs"]);
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toContain("Untrusted GitLab data");
  });

  it("keeps nothing more once another worker has the chat", async () => {
    const { db, client, warn, start, ended, ask } = await setUp(() => [
      [{ tool: "write_document", input: { name: "a.md", title: "A", content: "Late." } }],
      [{ text: "Written." }],
    ]);
    const { store, pool } = db;
    const save = store.saveDocument.bind(store);
    vi.spyOn(store, "saveDocument").mockImplementationOnce(async (...input) => {
      await pool.query(
        "UPDATE tasks SET locked_by='conversation:other', lease_expires_at=now()+interval '1 hour'",
      );
      return save(...input);
    });
    const write = vi.spyOn(store, "writeConversation");
    await start();
    const id = await ask("Write a document");
    // The first worker cannot even say that the turn failed. For the other one it goes on.
    await vi.waitFor(() =>
      expect(write).toHaveBeenLastCalledWith(id, expect.any(String), {
        kind: "failed",
        through: 0,
      }),
    );
    expect(await write.mock.results.at(-1)!.value).toBe(false);
    await ended(id, "running");
    expect(await client.documents(id)).toEqual([]);
    const events = await listAllEvents(client, id);
    expect(events.map((event) => event.type)).not.toContain("task.failed");
    expect(warn).not.toHaveBeenCalled();
  });

  it("leaves a turn to the next worker when what it starts from cannot be read", async () => {
    const { db, models, warn, start, ended, ask } = await setUp(() => [[{ text: "Hi." }]]);
    vi.spyOn(db.store, "loadTranscript").mockRejectedValueOnce(new Error("private detail"));
    await start();
    const id = await ask("Hello");
    await vi.waitFor(() => expect(warn.mock.calls).toEqual([[]]));
    await ended(id, "running");
    expect(models.requests).toHaveLength(0);
    // As once its lease has run out.
    await db.pool.query("UPDATE tasks SET lease_expires_at=now()-interval '1 second'");
    await db.store.recoverConversations(3);
    await ended(id, "completed");
  });

  it("goes on when the queue could not be read", async () => {
    const { db, warn, start, ended, ask } = await setUp(() => [[{ text: "Hi." }]]);
    const { store } = db;
    vi.spyOn(store, "recoverConversations").mockRejectedValueOnce(new Error("no connection"));
    const claim = vi.spyOn(store, "claimConversation").mockRejectedValueOnce(new Error("again"));
    await start();
    // The queue is looked at even when recovery failed.
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    expect(claim).toHaveBeenCalledTimes(1);
    claim.mockRejectedValueOnce(new Error("and again"));
    const first = await ask("Hello");
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(3));
    expect(claim).toHaveBeenCalledTimes(2);
    const second = await ask("Hello again");
    await Promise.all([ended(first, "completed"), ended(second, "completed")]);
    expect(warn.mock.calls).toEqual([[], [], []]);
  });
});
