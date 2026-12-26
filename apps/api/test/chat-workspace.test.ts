import { createClient, listAllEvents } from "@af/client/browser";
import { loadEnv, RepositoryError } from "@af/core";
import {
  commitToFixture,
  createGitFixture,
  ScriptedModel,
  type ScriptedRequest,
} from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationDiscovery } from "../src/discovery";
import { conversationRepositories } from "../src/repositories";
import { jiraFor } from "./fixture";

const newId = () => crypto.randomUUID();
const ref = { tla: "DEV", repo: "app" };
const source = { tla: "DEV", repo: "lib" };
const ask = { intent: "ask" } as const;

it.skipIf(!hasTestDatabase)(
  "organizes chats with an empty catalog and attaches authorized, pinned sources to the same history",
  async () => {
    const db = await createTestDatabase();
    const { store, pool } = db;
    const primary = await createGitFixture({ "index.ts": "export const app = 1;\n" });
    const lib = await createGitFixture({ "index.ts": "export const lib = 2;\n" });
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITLAB_ENABLED: "false",
      AF_GITHUB_ENABLED: "false",
    });
    const repositories = vi.fn(conversationRepositories(store, env));
    const discovery = conversationDiscovery(store, env, repositories);
    const app = await buildApp({
      discovery,
      store,
      auth: createTokenAuth(store),
      chat: { shell: true, unisolated: false, web: true, autoPublish: true, publishes: [] },
      privateRepositories: repositories,
      gitlabEnabled: false,
    });
    const named = ({ messages }: ScriptedRequest) =>
      JSON.stringify(messages).includes("somewhere") ? "somewhere" : "app";
    const models = new ScriptedModel((_, request) => {
      if (request.tools.some((t) => t.name === "select_repository"))
        return JSON.stringify(request.messages).includes("main service")
          ? [[{ text: "NONE" }]]
          : [[{ tool: "select_repository", input: { name: named(request) } }]];
      if (
        JSON.stringify(request.messages).includes("main service") &&
        request.tools.some((t) => t.name === "propose_repository")
      )
        return [
          ...(JSON.stringify(request.messages).includes("CODY-120")
            ? [[{ tool: "jira_issue", input: { issue: "CODY-120" } }]]
            : []),
          [{ tool: "search_repositories", input: { query: "app", offset: 0 } }],
          [{ tool: "propose_repository", input: { repository: "DEV/app" } }],
          [{ text: "Confirm the repository." }],
        ];
      if (
        JSON.stringify(request.messages).includes("somewhere") &&
        request.tools.some((t) => t.name === "ask_for_repository")
      )
        return [
          // As many as a turn may do. The app's own search for "somewhere" does not count.
          ...["a", "b", "c", "d", "e", "f"].map((query) => [
            { tool: "search_repositories", input: { query: query + "?", offset: 0 } },
          ]),
          [{ tool: "ask_for_repository", input: {} }],
          [{ text: "Which repository?" }],
        ];
      if (JSON.stringify(request.messages).includes("Other repositories of this chat"))
        return [
          [
            { tool: "read_file", input: { path: "index.ts", startLine: 1, endLine: 1 } },
            {
              tool: "read_file",
              input: { repository: "DEV/lib", path: "index.ts", startLine: 1, endLine: 1 },
            },
          ],
          [{ text: "Compare index.ts:1 with DEV/lib//index.ts:1." }],
        ];
      if (request.tools.some((t) => t.name === "search_repositories"))
        return [
          [{ tool: "search_repositories", input: { query: "lib", offset: 0 } }],
          [
            {
              tool: "read_file",
              input: { repository: "DEV/lib", path: "index.ts", startLine: 1, endLine: 1 },
            },
          ],
          [{ text: "The library exports lib.\nAF_SOURCES: DEV/lib//index.ts:1" }],
        ];
      return [[{ text: "Ask about the launch." }]];
    });
    const warn = vi.fn();
    let stop: (() => Promise<void>) | undefined;
    try {
      const sync = (selected: boolean) =>
        syncCatalog(
          pool,
          {
            version: 1,
            defaults: { scmProvider: "git" },
            users: ["owner", "admin", "outsider"].map((name) => ({
              name,
              email: name + "@example.com",
              admin: name === "admin",
              scm: {},
            })),
            tlas: selected
              ? [
                  {
                    key: "DEV",
                    name: "Dev",
                    description: "",
                    members: ["owner@example.com"],
                    submission: "members",
                    repos: [primary, lib].map((fixture, i) => ({
                      name: i ? "lib" : "app",
                      slug: fixture.path,
                      aliases: [],
                      description: "",
                      readOnly: false,
                    })),
                  },
                ]
              : [],
          },
          { scmProvider: "git" },
        );
      await sync(false);
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      async function client(name: string) {
        const token = generateToken();
        const user = (await store.findUserByEmail(name + "@example.com"))!;
        await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name });
        return { token, api: createClient({ token, baseUrl }) };
      }
      const { api: owner, token } = await client("owner");
      const { api: admin } = await client("admin");
      expect(await owner.catalog()).toMatchObject({ chatWorkspace: true });
      const project = await owner.saveProject({ name: "Launch" });
      const theirs = await admin.saveProject({ name: "Launch" });
      const body = { requestId: newId(), prompt: "Help me think", projectId: project.id };
      await expect(admin.createConversation(body)).rejects.toMatchObject({ status: 404 });
      await expect(
        owner.createConversation({ ...body, projectId: theirs.id }),
      ).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        owner.createConversation({ ...body, turn: { intent: "edit" } }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        owner.createConversation({ ...body, contextRepos: [source] }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(owner.createConversation({ ...body, baseBranch: "main" })).rejects.toMatchObject(
        { status: 400 },
      );
      const chat = await owner.createConversation(body);
      const { id } = chat;
      expect(chat).toMatchObject({
        repo: null,
        projectId: project.id,
        chat: { intent: "ask", repositories: [], execute: false, edit: false, scopeVersion: 0 },
      });
      expect((await owner.createConversation(body)).id).toBe(id);
      await expect(
        owner.createConversation({ ...body, projectId: undefined }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(admin.getTask(id)).rejects.toMatchObject({ status: 404 });
      await expect(admin.listEvents(id)).rejects.toMatchObject({ status: 404 });
      const move = await app.inject({
        method: "PUT",
        url: `/v1/conversations/${id}/project`,
        headers: { authorization: `Bearer ${token}` },
        payload: { projectId: null },
      });
      expect(move.statusCode).toBe(404);
      expect((await owner.getTask(id)).projectId).toBe(project.id);
      const renamed = await owner.saveProject({ ...project, name: "Launch plan" });
      expect((await owner.listTasks()).tasks[0]?.projectId).toBe(project.id);
      await owner.deleteProject(project.id, renamed.version);
      expect(await owner.getTask(id)).not.toHaveProperty("projectId");
      const selection = { version: 0, repositories: [ref, source] };
      await expect(owner.setChatRepositories(id, selection)).rejects.toMatchObject({ status: 409 });
      const wait = (taskId: string, status = "completed") =>
        vi.waitFor(async () => expect((await owner.getTask(taskId)).status).toBe(status), {
          timeout: 9000,
        });
      stop = await startConversations(store, models, env, warn, { repositories });
      await wait(id);
      await expect(
        owner.sendMessage(id, { text: "Fix it", requestId: newId(), turn: { intent: "edit" } }),
      ).rejects.toMatchObject({ status: 400 });
      await owner.sendMessage(id, { text: "What else?", requestId: newId(), turn: ask });
      await wait(id);
      expect(repositories).not.toHaveBeenCalled();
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
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain("Help me think");
      await expect(owner.setChatRepositories(id, selection)).rejects.toMatchObject({ status: 403 });
      await sync(true);
      await expect(admin.setChatRepositories(id, selection)).rejects.toMatchObject({ status: 404 });
      await expect(
        owner.setChatRepositories(id, { version: 0, repositories: [ref, ref] }),
      ).rejects.toMatchObject({ status: 400 });
      // Opt in to directory tools after first exercising a legacy worker.
      await stop();
      for (const [code, message] of [
        ["unreachable", /did not respond/],
        ["unavailable", /Check access/],
      ] as const) {
        const refuse = () => Promise.reject(new RepositoryError(code));
        repositories.mockReturnValueOnce({ open: refuse, authorize: refuse, resolve: refuse });
        await expect(
          owner.setChatRepositories(id, { version: 0, repositories: [ref] }),
        ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(message) as string });
      }
      // Jira is connected, which changes nothing for a chat that does not turn to it.
      const jira = jiraFor(true);
      stop = await startConversations(store, models, env, warn, { repositories, discovery, jira });
      const automatic = { ...ask, autoSelect: true } as const;
      const prompt = "Please put a test wherever it belongs iin app";
      const routed = await owner.createConversation({
        requestId: newId(),
        prompt,
        turn: automatic,
      });
      await wait(routed.id);
      expect(await owner.getTask(routed.id)).toMatchObject({
        repo: "app",
        turns: 1,
        chat: { intent: "edit", scopeVersion: 1, edit: true },
      });
      expect(await store.getTask(routed.id)).toMatchObject({ state: { baseSha: primary.head } });
      expect(models.requests.at(-1)?.tools.some((t) => t.name === "edit_files")).toBe(true);
      // A repository found by searching is attached in the same turn, with no confirmation.
      const searched = await owner.createConversation({
        requestId: newId(),
        prompt: "Add a test to our main service",
        turn: automatic,
      });
      await wait(searched.id);
      expect(await owner.getTask(searched.id)).toMatchObject({
        repo: "app",
        turns: 1,
        chat: { intent: "edit", scopeVersion: 1, edit: true },
      });
      expect(models.requests.at(-1)?.tools.some((t) => t.name === "edit_files")).toBe(true);
      const searchedEvents = await listAllEvents(owner, searched.id);
      expect(searchedEvents.filter((e) => e.type === "user.message")).toHaveLength(0);
      const completions = searchedEvents.filter((e) => e.type === "task.completed");
      expect(completions).toHaveLength(1);
      expect(completions[0]?.payload).toMatchObject({ summary: "The library exports lib." });
      expect(completions[0]?.payload).not.toHaveProperty("workIn");
      expect(completions[0]?.payload).not.toHaveProperty("chooseRepository");
      expect(jira.access).not.toHaveBeenCalled();
      // One that a ticket may have led to is only offered.
      const ticket = await owner.createConversation({
        requestId: newId(),
        prompt: "Fix CODY-120 in our main service",
        turn: automatic,
      });
      await wait(ticket.id);
      expect(jira.access).toHaveBeenCalled();
      expect((await owner.getTask(ticket.id)).repo).toBeNull();
      expect(
        (await listAllEvents(owner, ticket.id)).find((e) => e.type === "task.completed")?.payload,
      ).toMatchObject({ summary: "Confirm the repository.", workIn: { ref } });
      // With no repository to go on, the reply asks for one.
      const unnamed = await owner.createConversation({
        requestId: newId(),
        prompt: "Fix the typo somewhere",
        turn: automatic,
      });
      await wait(unnamed.id);
      expect((await owner.getTask(unnamed.id)).repo).toBeNull();
      expect(
        (await listAllEvents(owner, unnamed.id)).find((e) => e.type === "task.completed")?.payload,
      ).toMatchObject({ summary: "Which repository?", chooseRepository: true });
      expect(JSON.stringify(models.requests.at(-1)!.messages)).not.toContain("error-text");
      const followup = await owner.createConversation({ requestId: newId(), prompt, turn: ask });
      await wait(followup.id);
      expect((await owner.getTask(followup.id)).repo).toBeNull();
      await owner.sendMessage(followup.id, {
        requestId: newId(),
        text: "Ajoute un test dans app",
        turn: automatic,
      });
      await wait(followup.id);
      expect(await owner.getTask(followup.id)).toMatchObject({ repo: "app", turns: 2 });
      const selectionRequest = models.requests
        .filter((r) => r.tools.some((t) => t.name === "select_repository"))
        .at(-1);
      expect(JSON.stringify(selectionRequest?.messages)).not.toContain(prompt);
      const general = await owner.createConversation({
        requestId: newId(),
        prompt: "What does lib export?",
      });
      await wait(general.id);
      const preview = (await listAllEvents(owner, general.id)).findLast(
        (e) => e.type === "task.completed",
      )!;
      const original = { lines: ["export const lib = 2;"] };
      expect(await owner.taskSource(general.id, preview.seq, 0)).toEqual(original);
      await expect(admin.taskSource(general.id, preview.seq, 0)).rejects.toMatchObject({
        status: 404,
      });
      expect((await owner.getTask(general.id)).repo).toBeNull();
      const expected = { provider: "git" as const, slug: primary.path, sha: primary.head, turn: 2 };
      for (const stale of [
        { slug: lib.path },
        { provider: "github" as const },
        { sha: "0".repeat(40) },
        { turn: 1 },
      ]) {
        await expect(
          owner.setChatRepositories(id, { ...selection, expected: { ...expected, ...stale } }),
        ).rejects.toMatchObject({ status: 409 });
      }
      expect((await owner.getTask(id)).repo).toBeNull();
      await owner.setChatRepositories(general.id, { version: 0, repositories: [ref] });
      const attached = await owner.setChatRepositories(id, { ...selection, expected });
      expect(attached).toMatchObject({
        id,
        repo: "app",
        turns: 2,
        chat: { scopeVersion: 1, edit: true, repositories: [ref, source] },
      });
      expect(await store.getTask(id)).toMatchObject({
        state: { baseSha: primary.head },
        options: { contextRepos: [{ revision: { sha: lib.head } }] },
      });
      await expect(owner.setChatRepositories(id, selection)).rejects.toMatchObject({ status: 409 });
      await expect(
        owner.setChatRepositories(id, { version: 1, repositories: [source] }),
      ).rejects.toMatchObject({ status: 409 });
      const follow = { requestId: newId(), text: "Compare the two files", turn: ask };
      await expect(owner.sendMessage(id, follow)).rejects.toMatchObject({ status: 409 });
      const nextSha = await commitToFixture(lib, {
        "index.ts": "export const lib = 3;\n",
        "added.ts": "export {};\n",
      });
      const files = { taskId: id, version: 1, source: 1 };
      expect(await owner.repositoryFiles(files)).toEqual({ paths: ["index.ts"], truncated: false });
      expect((await owner.repositoryFiles(source)).paths).toEqual(["added.ts", "index.ts"]);
      await expect(admin.repositoryFiles(files)).rejects.toMatchObject({ status: 404 });
      const { api: outsider } = await client("outsider");
      await expect(outsider.repositoryFiles(source)).rejects.toMatchObject({ status: 403 });
      await expect(owner.repositoryFiles({ ...files, version: 0 })).rejects.toMatchObject({
        status: 409,
      });
      await expect(owner.repositoryFiles({ ...files, source: 2 })).rejects.toMatchObject({
        status: 403,
      });
      await expect(owner.repositoryFiles({ ...files, ...source })).rejects.toMatchObject({
        status: 400,
      });
      // The citation belongs to the discovery answer, independent of the
      // current working repository and the library's new HEAD.
      expect(await owner.taskSource(general.id, preview.seq, 0)).toEqual(original);
      await owner.sendMessage(id, { ...follow, scopeVersion: 1 });
      await wait(id);
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain("Help me think");
      const events = await listAllEvents(owner, id);
      const seq = events.findLast((e) => e.type === "task.completed")!.seq;
      expect(await owner.taskSource(id, seq, 0)).toEqual({ lines: ["export const app = 1;"] });
      expect(await owner.taskSource(id, seq, 1)).toEqual({ lines: ["export const lib = 2;"] });
      await expect(admin.taskSource(id, seq, 0)).rejects.toMatchObject({ status: 404 });
      await expect(owner.taskSource(id, seq, 2)).rejects.toMatchObject({ status: 404 });
      expect(events.findLast((e) => e.type === "task.completed")?.payload.citations).toMatchObject([
        { path: "index.ts", sha: primary.head },
        { path: "index.ts", repository: "DEV/lib", sha: lib.head },
      ]);
      expect(
        (await owner.setChatRepositories(id, { version: 1, repositories: [ref] })).chat
          ?.repositories,
      ).toMatchObject([ref]);
      await expect(owner.taskSource(id, seq, 1)).rejects.toMatchObject({ status: 404 });
      await expect(
        owner.sendMessage(id, { ...follow, requestId: newId(), scopeVersion: 1 }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(owner.sendMessage(id, { ...follow, scopeVersion: 2 })).rejects.toMatchObject({
        status: 409,
      });
      expect((await owner.sendMessage(id, { ...follow, scopeVersion: 1 })).turns).toBe(3);
      const multi = {
        requestId: newId(),
        prompt: "Compare again",
        ...ref,
        contextRepos: [source],
        turn: ask,
      };
      const both = await owner.createConversation(multi);
      expect((await owner.createConversation(multi)).id).toBe(both.id);
      await expect(owner.createConversation({ ...multi, contextRepos: [] })).rejects.toMatchObject({
        status: 409,
      });
      await wait(both.id);
      expect(await store.getTask(both.id)).toMatchObject({
        options: { contextRepos: [{ revision: { sha: nextSha } }] },
      });
      expect(warn).not.toHaveBeenCalled();
      const before = models.requests.length;
      await pool.query("UPDATE repos SET active=false WHERE name='lib'");
      await expect(
        owner.repositoryFiles({ taskId: both.id, version: 0, source: 1 }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(owner.taskSource(general.id, preview.seq, 0)).rejects.toMatchObject({
        status: 404,
      });
      await owner.sendMessage(both.id, { requestId: newId(), text: "What changed?", turn: ask });
      await wait(both.id, "failed");
      expect(models.requests).toHaveLength(before);
      expect(
        (await owner.setChatRepositories(both.id, { version: 0, repositories: [ref] })).chat
          ?.scopeVersion,
      ).toBe(1);
    } finally {
      await stop?.();
      await app.close();
      await db.cleanup();
      await primary.cleanup();
      await lib.cleanup();
    }
  },
  40000,
);
