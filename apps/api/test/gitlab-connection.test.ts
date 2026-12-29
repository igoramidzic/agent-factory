import { listAllEvents } from "@af/client/browser";
import { chatCapabilities, createSecretBox, loadEnv } from "@af/core";
import { ScriptedModel, type ScriptedRequest, type ScriptedTurn } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationDiscovery } from "../src/discovery";
import { createGitLabConnect } from "../src/gitlab";
import { createGitLabAccounts } from "../src/gitlab-accounts";
import { chatGitLab } from "../src/gitlab-requests";
import { conversationRepositories } from "../src/repositories";
import { signIn } from "./fixture";

const url = "https://code.test";
const sha = "a".repeat(40);
const email = "ada@example.test";
/** What the browser comes back with from GitLab's page. */
const agreed = { code: "good-code", codeVerifier: "v".repeat(43), redirectUri: "https://af.test/" };

/** GitLab with two saved projects. It knows only the tokens in `valid`. */
function fakeGitLab(valid: Set<string>) {
  const real = globalThis.fetch;
  const status = { down: false, level: 40 };
  vi.stubGlobal("fetch", async (...[target, init]: Parameters<typeof fetch>) => {
    if (typeof target !== "string" || !target.startsWith(url)) return real(target, init);
    if (status.down) return new Response("Bad gateway", { status: 502 });
    if (target === url + "/oauth/token")
      return Response.json({ access_token: "oauth-ada", refresh_token: "r", expires_in: 7200 });
    const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "");
    if (!token || !valid.has(token))
      return Response.json({ message: "401 Unauthorized" }, { status: 401 });
    const path = target.slice((url + "/api/v4").length);
    if (path === "/user") return Response.json({ id: 7, username: "ada", name: "Ada" });
    if (path.startsWith("/personal_access_tokens/self"))
      return Response.json({ name: "t", scopes: ["api"], expires_at: null });
    if (path.includes("/repository/branches/")) return Response.json({ commit: { id: sha } });
    if (path.includes("/repository/commits/")) return Response.json({ id: sha });
    if (path.includes("/repository/tree")) return Response.json([]);
    return Response.json({
      id: 1,
      path_with_namespace: decodeURIComponent(path.split("/")[2]!.split("?")[0]!),
      default_branch: "main",
      permissions: { project_access: { access_level: status.level } },
    });
  });
  onTestFinished(() => void vi.unstubAllGlobals());
  return status;
}

async function setUp(script: (run: number, request: ScriptedRequest) => ScriptedTurn[]) {
  const db = await createTestDatabase();
  onTestFinished(() => db.cleanup());
  const { store, pool } = db;
  await syncCatalog(
    pool,
    {
      version: 1,
      defaults: { scmProvider: "gitlab" },
      users: [{ name: "Ada", email, admin: false, scm: {} }],
      tlas: [
        {
          key: "PAY",
          name: "Payments",
          description: "",
          members: [email],
          submission: "members",
          repos: ["ledger", "web"].map((name) => ({
            name,
            slug: "pay/" + name,
            readOnly: false,
            aliases: [],
            description: "",
          })),
        },
      ],
    },
    { scmProvider: "gitlab" },
  );
  const env = loadEnv({
    AF_PROFILE: "local",
    AF_AUTH_PROVIDER: "token",
    AF_GITLAB_ENABLED: "true",
    AF_GITLAB_PLUGIN: "true",
    AF_GITHUB_ENABLED: "false",
    AF_SCM_GITLAB_URL: url,
  });
  const valid = new Set(["oauth-ada"]);
  const host = fakeGitLab(valid);
  const accounts = createGitLabAccounts({
    url,
    store,
    secrets: createSecretBox("a test key"),
    oauth: { clientId: "app" },
  });
  const token = accounts.tokenForUser;
  const repositories = conversationRepositories(store, env, token);
  const gitlab = createGitLabConnect({
    url,
    directory: (userId) => accounts.directoryForUser(userId),
    store,
    catalogPath: null,
    plugin: true,
  });
  const app = await buildApp({
    store,
    auth: createTokenAuth(store),
    privateRepositories: repositories,
    chat: chatCapabilities(env),
    gitlabEnabled: true,
    gitlab,
    plugins: { jira: undefined, gitlab: accounts },
  });
  onTestFinished(() => app.close());
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = await signIn(store, baseUrl, email);
  const models = new ScriptedModel(script);
  const warn = vi.fn();
  const stop = await startConversations(store, models, env, warn, {
    repositories,
    discovery: conversationDiscovery(store, env, repositories, token),
    projects: gitlab,
    gitlab: chatGitLab(store, env, token, accounts.confirmedToken),
  });
  onTestFinished(stop);
  const ended = (id: string, status: string, turns = 1) =>
    vi.waitFor(async () => expect(await client.getTask(id)).toMatchObject({ status, turns }), {
      timeout: 2500,
    });
  const answer = async (id: string) =>
    (await listAllEvents(client, id)).findLast((e) => e.type === "task.completed")?.payload;
  /** A chat as a project starts it: with its repositories already chosen. */
  const inProject = async (prompt: string) =>
    (
      await client.createConversation({
        prompt,
        requestId: crypto.randomUUID(),
        tla: "PAY",
        repo: "ledger",
        contextRepos: [{ tla: "PAY", repo: "web" }],
        turn: { intent: "ask" },
      })
    ).id;
  const ask = async (prompt: string) =>
    (await client.createConversation({ prompt, requestId: crypto.randomUUID() })).id;
  const connected = async () =>
    (await client.plugins()).plugins.find(({ id }) => id === "gitlab")?.connected;
  return { client, pool, models, warn, valid, host, ended, answer, inProject, ask, connected };
}

describe.skipIf(!hasTestDatabase)("a chat that needs GitLab", () => {
  const request = "Add a unit test";

  it("asks for the account when its repositories are there, then goes on", async () => {
    const chat = await setUp(() => [[{ text: "Done." }]]);
    const id = await chat.inProject(request);
    await chat.ended(id, "completed");
    const asked = await chat.answer(id);
    expect(asked).toMatchObject({ connect: "gitlab", continueRequest: request });
    expect(asked).toMatchObject({ summary: expect.stringContaining("GitLab account") as string });
    // It has nothing to say yet, so no model was asked.
    expect(chat.models.requests).toHaveLength(0);
    expect(chat.warn).not.toHaveBeenCalled();

    await chat.client.connectGitLab(agreed);
    await chat.client.sendMessage(id, { text: "GitLab is connected now.\n\n" + request });
    await chat.ended(id, "completed", 2);
    const done = await chat.answer(id);
    expect(done).toMatchObject({ summary: "Done.", revision: { sha } });
    expect(done).not.toHaveProperty("connect");

    // The same for a chat that has worked already.
    await chat.client.disconnectPlugin("gitlab");
    await chat.client.sendMessage(id, { text: "Now another one" });
    await chat.ended(id, "completed", 3);
    expect(await chat.answer(id)).toMatchObject({
      connect: "gitlab",
      continueRequest: "Now another one",
    });
  });

  it("asks for a project that was made before the account was disconnected", async () => {
    const chat = await setUp(() => [[{ text: "Done." }]]);
    await chat.client.connectGitLab(agreed);
    // Its repositories are the person's own, picked from GitLab.
    for (const slug of ["me/boxes", "me/deploy"]) await chat.client.setGitLabRepo(slug, true);
    const [first, second] = ["boxes", "deploy"].map((repo) => ({ tla: "gitlab", repo }));
    const project = await chat.client.saveProject({
      name: "Boxes",
      repositories: [first!, second!],
    });
    await chat.client.disconnectPlugin("gitlab");
    for (const baseBranch of [undefined, "main"]) {
      const { id } = await chat.client.createConversation({
        prompt: "hi",
        requestId: crypto.randomUUID(),
        projectId: project.id,
        ...first!,
        ...(baseBranch && { baseBranch }),
        contextRepos: [{ ...second!, ...(baseBranch && { baseBranch }) }],
        turn: { intent: "edit" },
      });
      await chat.ended(id, "completed");
      expect(await chat.answer(id)).toMatchObject({ connect: "gitlab", continueRequest: "hi" });
      await chat.client.sendMessage(id, { text: "h" });
      await chat.ended(id, "completed", 2);
      expect(await chat.answer(id)).toMatchObject({ connect: "gitlab", continueRequest: "h" });
    }
  });

  it("lets a turn change what its owner may push to by now, but not what the catalog holds", async () => {
    const chat = await setUp(() => [[{ text: "Done." }]]);
    await chat.client.connectGitLab(agreed);
    for (const slug of ["me/boxes", "me/deploy"]) await chat.client.setGitLabRepo(slug, true);
    // As when both were added by someone who could only read them.
    await chat.pool.query("UPDATE repos SET read_only = true");
    const held = async () =>
      (await chat.client.catalog()).tlas
        .flatMap(({ repos }) => repos)
        .flatMap(({ slug, readOnly }) => (readOnly ? [slug] : []))
        .sort();
    const all = ["me/boxes", "me/deploy", "pay/ledger", "pay/web"];
    chat.host.level = 20;
    const { id } = await chat.client.createConversation({
      prompt: "hi",
      requestId: crypto.randomUUID(),
      tla: "gitlab",
      repo: "boxes",
      contextRepos: [{ tla: "gitlab", repo: "deploy" }],
      turn: { intent: "ask" },
    });
    await chat.ended(id, "completed");
    expect(await held()).toEqual(all);

    chat.host.level = 30;
    await chat.client.sendMessage(id, { text: "And now?" });
    await chat.ended(id, "completed", 2);
    expect(await held()).toEqual(["pay/ledger", "pay/web"]);

    const other = await chat.inProject("What is this?");
    await chat.ended(other, "completed");
    expect(await held()).toEqual(["pay/ledger", "pay/web"]);
    expect(chat.warn).not.toHaveBeenCalled();
  });

  it("asks again once GitLab no longer accepts the account", async () => {
    const chat = await setUp(() => [[{ text: "Done." }]]);
    await chat.client.connectGitLab(agreed);
    // As when the token ran out, or was revoked on GitLab's own pages.
    chat.valid.clear();
    expect(await chat.connected()).toBe(true);
    const id = await chat.inProject(request);
    await chat.ended(id, "completed");
    expect(await chat.answer(id)).toMatchObject({ connect: "gitlab", continueRequest: request });
    // So the button connects it, and does not go on as if nothing was missing.
    expect(await chat.connected()).toBe(false);
  });

  it("keeps the account while GitLab is only down", async () => {
    const chat = await setUp(() => [[{ text: "Done." }]]);
    await chat.client.connectGitLab(agreed);
    chat.host.down = true;
    const id = await chat.inProject(request);
    await chat.ended(id, "failed");
    expect(await chat.answer(id)).toBeUndefined();
    expect(await chat.connected()).toBe(true);
  });

  it.each(["none", "refused"])(
    "says what is missing when the agent tries a saved repository (account: %s)",
    async (account) => {
      const chat = await setUp(() => [
        [{ tool: "search_repositories", input: { query: "ledger" } }],
        [{ tool: "read_file", input: { path: "README.md", repository: "PAY/ledger" } }],
        // It does not call connect_gitlab, as a model may not.
        [{ text: "I need GitLab for that." }],
      ]);
      if (account === "refused") {
        await chat.client.connectGitLab(agreed);
        chat.valid.clear();
      }
      const id = await chat.ask("What does the ledger do?");
      await chat.ended(id, "completed");
      const [first] = chat.models.requests;
      expect(first!.tools).toContainEqual({ name: "connect_gitlab" });
      const last = JSON.stringify(chat.models.requests.at(-1)!.messages);
      expect(last).toContain("GitLab is not connected");
      expect(last).not.toContain("Check your access");
      expect(await chat.answer(id)).toMatchObject({
        connect: "gitlab",
        continueRequest: "What does the ledger do?",
      });
    },
  );
});
