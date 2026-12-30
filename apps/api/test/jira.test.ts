import { createGitLabConnect } from "../src/gitlab";
import { createClient } from "@af/client";
import { PgJiraDemo } from "@af/db";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished } from "vitest";
import { buildApp } from "../src/app";
import { createLocalAuth } from "../src/auth";
import { loadCatalog, newPerson, serve, signIn, testDatabase } from "./fixture";

it.skipIf(!hasTestDatabase)(
  "shares Jira issues but starts exactly one chat with the assigned commenter's own GitLab connection",
  async () => {
    const db = await testDatabase();
    let connected = false;
    const store = db.store;
    const demo = new PgJiraDemo(db.pool);
    const baseUrl = await serve(store, {
      jiraDemo: demo,
      jiraPersonalGitLab: async () => connected,
      maxActiveTasks: 1,
    });
    for (const endpoint of ["token", "comment", "webhook"]) {
      const response = await fetch(baseUrl + "/internal/jira-demo/" + endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(401);
    }
    await expect(createClient({ baseUrl }).jiraBoard()).rejects.toMatchObject({ status: 401 });
    await loadCatalog(db.pool, {
      tlas: [
        {
          key: "PAY",
          name: "Payments",
          submission: "any-user",
          repos: [{ name: "ledger", slug: "acme/ledger" }],
        },
      ],
    });
    const ada = await newPerson(store, baseUrl, "Ada");
    const eve = await newPerson(store, baseUrl, "Eve");
    const { id } = (await ada.me()).user;
    const { id: eveId } = (await eve.me()).user;
    await signIn(store, baseUrl, "ada@example.com");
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
  },
);

it.skipIf(!hasTestDatabase)(
  "limits machine Git starts to local sessions and refuses forged comment authors",
  async () => {
    const db = await testDatabase();
    const store = db.store;
    const demo = new PgJiraDemo(db.pool);
    const auth = createLocalAuth(store, { email: "pat@example.com", displayName: "Pat" });
    const local = await buildApp({ store, auth, jiraDemo: demo });
    onTestFinished(() => local.close());
    const shared = await serve(store, { jiraDemo: demo });
    await loadCatalog(db.pool, {
      defaults: { scmProvider: "git" },
      tlas: [
        {
          key: "DEV",
          name: "Dev",
          submission: "any-user",
          repos: [{ name: "website", slug: "acme/website" }],
        },
      ],
    });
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
    const remote = await signIn(store, shared, "pat@example.com");
    await remote.changeJira(command);
    expect((await remote.jiraBoard()).comments.at(-1)?.body).toContain("single-user");
    expect((await client.listTasks()).tasks).toHaveLength(0);
    await client.changeJira({ ...command, nonce: crypto.randomUUID() });
    expect((await client.listTasks()).tasks).toHaveLength(1);
    expect((await client.jiraBoard()).comments.at(-1)?.task?.status).toBe("queued");
  },
);

it.skipIf(!hasTestDatabase)(
  "discovers an unsaved project as the assigned author and rejects blocked projects",
  async () => {
    const db = await testDatabase();
    const { store } = db;
    const lookups: string[] = [];
    const baseUrl = await serve(store, {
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
    const client = await newPerson(store, baseUrl, "Pat");
    const { id } = (await client.me()).user;
    const other = await newPerson(store, baseUrl, "Other");
    const issue = (await client.jiraBoard()).issues.find((i) => i.assignee === id)!;
    const command = (project: string) =>
      ({
        action: "comment",
        id: issue.id,
        revision: issue.revision,
        nonce: crypto.randomUUID(),
        body: "@Codi-Integration implement this ticket\nRepo: gitlab:group/sub/" + project,
      }) as const;
    await other.changeJira(command("portal"));
    expect(lookups).toEqual([]);
    await client.changeJira(command("blocked"));
    expect((await client.jiraBoard()).comments.at(-1)?.body).toContain("writable");
    expect((await client.listTasks()).tasks).toEqual([]);
    expect((await client.catalog()).tlas).toEqual([]);
    await client.changeJira(command("portal"));
    expect(lookups).toEqual([id, id]);
    expect((await client.listTasks()).tasks).toMatchObject([{ repo: "portal", status: "queued" }]);
    expect((await other.catalog()).tlas).toEqual([]);
  },
);
