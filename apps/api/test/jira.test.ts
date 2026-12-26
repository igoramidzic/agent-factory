import { createGitLabConnect } from "../src/gitlab";
import { createClient } from "@af/client";
import { PgJiraDemo, syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { it, expect } from "vitest";
import { buildApp } from "../src/app";
import { createLocalAuth, createTokenAuth, generateToken, hashToken } from "../src/auth";

it.skipIf(!hasTestDatabase)(
  "shares Jira issues but starts exactly one chat with the assigned commenter's own GitLab connection",
  async () => {
    const db = await createTestDatabase();
    let connected = false;
    const store = db.store;
    const demo = new PgJiraDemo(db.pool);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      jiraDemo: demo,
      jiraPersonalGitLab: async () => connected,
      maxActiveTasks: 1,
    });
    try {
      const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
      for (const endpoint of ["token", "comment", "webhook"]) {
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/internal/jira-demo/" + endpoint,
              payload: {},
            })
          ).statusCode,
        ).toBe(401);
      }
      await expect(createClient({ baseUrl }).jiraBoard()).rejects.toMatchObject({ status: 401 });
      await syncCatalog(
        db.pool,
        {
          version: 1,
          defaults: { scmProvider: "gitlab" },
          users: [],
          tlas: [
            {
              key: "PAY",
              name: "Payments",
              description: "",
              submission: "any-user",
              members: [],
              repos: [
                {
                  name: "ledger",
                  slug: "acme/ledger",
                  description: "",
                  aliases: [],
                  readOnly: false,
                },
              ],
            },
          ],
        },
        { scmProvider: "gitlab" },
      );
      async function signIn(name: string) {
        const user = await store.upsertUser({
          email: name + "@example.com",
          displayName: name,
          isAdmin: false,
          scmLogins: {},
        });
        const token = generateToken();
        await store.createApiToken({ userId: user.id, name: "test", tokenHash: hashToken(token) });
        return { client: createClient({ baseUrl, token }), id: user.id };
      }
      const { client: ada, id } = await signIn("Ada");
      const { client: eve, id: eveId } = await signIn("Eve");
      await signIn("Ada");
      expect((await ada.me()).jiraDemo).toBe(true);
      const board = await ada.jiraBoard();
      expect(board.issues.filter((i) => i.assignee === id)).toHaveLength(1);
      expect(board.people.map((p) => p.name)).toEqual(expect.arrayContaining(["Eve", "Ada"]));
      const issue = await ada.changeJira({
        action: "create",
        fields: {
          summary: "Fix retry",
          label: "API",
          priority: "High",
          description: "Repo: ledger\nDo not lose writes.",
          status: "New",
          kind: "Bug",
          assignee: null,
        },
      });
      const update = {
        action: "update",
        ...issue,
        revision: 1,
        fields: { status: "Ready", assignee: id },
        before: board.issues.find((i) => i.status === "Ready")!.id,
      } as const;
      await ada.changeJira(update);
      await expect(eve.changeJira(update)).rejects.toMatchObject({ status: 409 });
      const current = async () => (await ada.jiraBoard()).issues.find((i) => i.id === issue.id)!;
      expect(await current()).toMatchObject({
        revision: 2,
        assignee: id,
        reporter: id,
        label: "API",
        status: "Ready",
      });
      await expect(
        ada.changeJira({ ...update, revision: 2, fields: { assignee: crypto.randomUUID() } }),
      ).rejects.toMatchObject({ status: 422 });
      const command = (body = "@Codi-Integration implement this ticket") =>
        ({ action: "comment", ...issue, revision: 2, body, nonce: crypto.randomUUID() }) as const;
      const replies = async () => (await ada.jiraBoard()).comments.filter((c) => c.bot);
      await eve.changeJira(command("Hello"));
      await eve.changeJira(command());
      expect((await replies()).at(-1)?.body).toContain("assignee");
      await ada.changeJira(command());
      expect((await replies()).at(-1)?.body).toContain("personal GitLab");
      expect((await ada.listTasks()).tasks).toEqual([]);
      connected = true;
      const start = command();
      await Promise.all([ada.changeJira(start), ada.changeJira(start)]);
      const [task] = (await ada.listTasks()).tasks;
      expect(task).toMatchObject({
        status: "queued",
        repo: "ledger",
      });
      expect(task?.prompt).toContain("Do not lose writes");
      expect((await replies()).at(-1)?.task?.id).toBe(task!.id);
      expect((await eve.jiraBoard()).comments.every((c) => !c.task)).toBe(true);
      expect((await eve.listTasks()).tasks).toEqual([]);
      await ada.changeJira(command());
      expect((await replies()).at(-1)?.body).toContain("too many chats");
      await expect(ada.changeJira({ ...start, body: "changed" })).rejects.toMatchObject({
        status: 409,
      });
      await ada.changeJira({
        ...update,
        before: undefined,
        revision: 2,
        fields: { assignee: eveId },
      });
      await db.setTask(task!.id, { status: "completed" });
      const link = async () => (await replies()).find((c) => c.task)?.task?.mr;
      expect(await link()).toBeNull();
      await db.pool.query(
        "INSERT INTO private_publications(id,task_id,receipt,policy,previous_status) VALUES(gen_random_uuid(),$1,$2,'{}','completed')",
        [task!.id, { phase: "published", link: { number: 9, url: "https://git.example/mr/9" } }],
      );
      expect(await link()).toBe("https://git.example/mr/9");
      await ada.deleteTask(task!.id);
      await ada.changeJira(start);
      expect((await ada.listTasks()).tasks).toEqual([]);
    } finally {
      await app.close();
      await db.cleanup();
    }
  },
);

it.skipIf(!hasTestDatabase)(
  "limits machine Git starts to local sessions and refuses forged comment authors",
  async () => {
    const db = await createTestDatabase();
    const store = db.store;
    const demo = new PgJiraDemo(db.pool);
    const auth = createLocalAuth(store, { email: "pat@example.com", displayName: "Pat" });
    const local = await buildApp({ store, auth, jiraDemo: demo });
    const shared = await buildApp({ store, auth: createTokenAuth(store), jiraDemo: demo });
    try {
      await syncCatalog(
        db.pool,
        {
          version: 1,
          defaults: { scmProvider: "git" },
          users: [],
          tlas: [
            {
              key: "DEV",
              name: "Dev",
              description: "",
              submission: "any-user",
              members: [],
              repos: [
                {
                  name: "website",
                  slug: "acme/website",
                  description: "",
                  aliases: [],
                  readOnly: false,
                },
              ],
            },
          ],
        },
        { scmProvider: "git" },
      );
      const client = createClient({ baseUrl: await local.listen({ port: 0, host: "127.0.0.1" }) });
      const userId = (await client.me()).user.id;
      const issue = (await client.jiraBoard()).issues.find((i) => i.assignee === userId)!;
      const command = {
        action: "comment",
        id: issue.id,
        revision: issue.revision,
        nonce: crypto.randomUUID(),
        body: "@Codi-Integration implement this in website",
      } as const;
      expect(
        (
          await local.inject({
            url: "/v1/jira",
            method: "POST",
            payload: { ...command, author: crypto.randomUUID() },
          })
        ).statusCode,
      ).toBe(400);
      const token = generateToken();
      await store.createApiToken({ userId, name: "test", tokenHash: hashToken(token) });
      const remote = createClient({
        baseUrl: await shared.listen({ port: 0, host: "127.0.0.1" }),
        token,
      });
      await remote.changeJira(command);
      expect((await remote.jiraBoard()).comments.at(-1)?.body).toContain("single-user");
      expect((await client.listTasks()).tasks).toHaveLength(0);
      await client.changeJira({ ...command, nonce: crypto.randomUUID() });
      expect((await client.listTasks()).tasks).toHaveLength(1);
      expect((await client.jiraBoard()).comments.at(-1)?.task?.status).toBe("queued");
    } finally {
      await local.close();
      await shared.close();
      await db.cleanup();
    }
  },
);

it.skipIf(!hasTestDatabase)(
  "discovers an unsaved project as the assigned author and rejects blocked projects",
  async () => {
    const db = await createTestDatabase();
    const { store } = db;
    const lookups: string[] = [];
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      jiraDemo: new PgJiraDemo(db.pool),
      jiraPersonalGitLab: async () => true,
      gitlab: createGitLabConnect({
        store,
        url: "https://gitlab.example",
        catalogPath: null,
        directory: async (user) => ({
          url: "https://gitlab.example",
          whoami: async () => ({ id: user, login: "pat", name: "Pat", email: null }),
          tokenInfo: async () => null,
          listProjects: async () => [],
          getProject: async (path, options) => {
            lookups.push(user);
            expect(options?.verifyDeveloper).toBe(true);
            return {
              path,
              description: "",
              url: "https://gitlab.example/" + path,
              defaultBranch: "main",
              role: "developer",
              canPush: !path.endsWith("blocked"),
              archived: false,
            };
          },
        }),
      }),
    });
    try {
      const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
      async function login(name: string) {
        const user = await store.upsertUser({
          email: name + "@example.com",
          displayName: name,
          isAdmin: false,
          scmLogins: {},
        });
        const token = generateToken();
        await store.createApiToken({ userId: user.id, name: "test", tokenHash: hashToken(token) });
        return { client: createClient({ baseUrl, token }), id: user.id };
      }
      const { client, id } = await login("Pat");
      const other = await login("Other");
      const issue = (await client.jiraBoard()).issues.find((i) => i.assignee === id)!;
      const command = (project: string) =>
        ({
          action: "comment",
          id: issue.id,
          revision: issue.revision,
          nonce: crypto.randomUUID(),
          body: "@Codi-Integration implement this ticket\nRepo: gitlab:group/sub/" + project,
        }) as const;
      await other.client.changeJira(command("portal"));
      expect(lookups).toEqual([]);
      await client.changeJira(command("blocked"));
      expect((await client.jiraBoard()).comments.at(-1)?.body).toContain("writable");
      expect((await client.listTasks()).tasks).toEqual([]);
      expect((await client.catalog()).tlas).toEqual([]);
      await client.changeJira(command("portal"));
      expect(lookups).toEqual([id, id]);
      expect((await client.listTasks()).tasks).toMatchObject([
        { repo: "portal", status: "queued" },
      ]);
      expect((await other.client.catalog()).tlas).toEqual([]);
    } finally {
      await app.close();
      await db.cleanup();
    }
  },
);
