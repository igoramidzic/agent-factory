import { initialState, StoreError, type FactoryConfig } from "@af/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compareSchema, migrate, syncCatalog } from "../src/index";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "../src/testing";
import { config, seedTask, seedUser, sleep, waitFor } from "./helpers";

describe.skipIf(!hasTestDatabase)("PgStore", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.cleanup();
  });

  const rejectsWith = async (promise: Promise<unknown>, code: StoreError["code"]) => {
    const error = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StoreError);
    expect((error as StoreError).code).toBe(code);
  };

  // Tests share one database, so each claims only its own tasks by draining the queue first.
  const drainQueue = async () => {
    await db.pool.query("UPDATE tasks SET status = 'cancelled' WHERE status = 'queued'");
  };

  it("only replaces the provisional title and leaves a fast runner's checkpoint alone", async () => {
    const user = await seedUser(db, "titles@example.com");
    const state = { ...initialState(), hasOpeningTitle: true };
    const task = await db.store.createTask({
      requesterId: user.id,
      prompt: "please help",
      title: "Help",
      options: {},
      state,
    });
    const running = { ...state, baseBranch: "main" };
    await db.store.updateTask(task.id, { status: "running", state: running });
    await db.store.finishOpeningTitle(task.id, "Help", "Fix retries");
    await db.store.finishOpeningTitle(task.id, "Help", "Stale");
    expect(await db.store.getTask(task.id)).toMatchObject({ title: "Fix retries", state: running });
    await db.store.updateTask(task.id, { status: "completed" });
    await db.store.finishOpeningTitle(task.id, "Fix retries", "Late task title");
    expect((await db.store.getTask(task.id))?.title).toBe("Fix retries");
    await db.store.updateTask(task.id, { status: "cancelled" });
    await db.store.finishOpeningTitle(task.id, "Fix retries", "Too late");
    expect((await db.store.getTask(task.id))?.title).toBe("Fix retries");
  });

  it("keeps a person's title over a late generated one and announces the rename", async () => {
    const user = await seedUser(db, "renames@example.com");
    const task = await db.store.createTask({
      requesterId: user.id,
      prompt: "Help",
      title: "Help",
      options: {},
      state: { ...initialState(), hasOpeningTitle: true },
    });
    const listener = await db.pool.connect();
    try {
      const heard: string[] = [];
      listener.on("notification", (message) => heard.push(message.payload ?? ""));
      await listener.query("LISTEN af_tasks");
      const renamed = await db.store.renameTask(task.id, "My name");
      expect(renamed).toMatchObject({ title: "My name", updatedAt: task.updatedAt });
      await waitFor(() => heard.some((payload) => payload.includes(task.id)));
    } finally {
      listener.release(true);
    }
    await db.store.finishOpeningTitle(task.id, "Help", "Generated");
    expect((await db.store.getTask(task.id))?.title).toBe("My name");
    await db.store.deleteTask(task.id);
    await expect(db.store.renameTask(task.id, "Gone")).rejects.toMatchObject({ code: "not_found" });
  });

  it("ignores a late opening title after archiving or starting another chat turn", async () => {
    const user = await seedUser(db, "chat-titles@example.com");
    const chat = await db.store.createTask({
      requesterId: user.id,
      prompt: "Help",
      title: "Help",
      options: { workflow: "conversation" },
      state: { ...initialState(), hasOpeningTitle: true },
    });
    await db.store.updateTask(chat.id, { status: "completed" });
    await db.store.setArchived(chat.id, true);
    await db.store.finishOpeningTitle(chat.id, "Help", "Archived");
    expect((await db.store.getTask(chat.id))?.title).toBe("Help");
    await db.store.setArchived(chat.id, false);
    await db.store.postMessage(chat.id, "More details");
    await db.store.finishOpeningTitle(chat.id, "Help", "Stale");
    expect((await db.store.getTask(chat.id))?.title).toBe("Help");
    await db.store.deleteTask(chat.id);
  });

  it("migrations are idempotent", async () => {
    expect(await migrate(db.pool)).toEqual([]);
    const { rows } = await db.pool.query<{ version: string }>(
      "SELECT version FROM schema_migrations",
    );
    expect(rows.map((r) => r.version).sort()).toEqual([
      "0001_init",
      "0002_conversations",
      "0003_transcripts_json",
      "0004_accounts",
      "0005_settings",
      "0006_runners",
      "0007_runner_samples",
      "0008_runner_history",
      "0009_suggestion_dismissals",
      "0010_check_dismissals",
      "0011_suggestion_automation",
      "0012_task_updates",
      "0013_onboarding",
      "0014_warm_runners",
      "0015_workspace_deadline",
      "0016_workspace_extensions",
      "0017_agent_intake",
      "0018_jira_demo",
      "0019_clarification",
      "0020_runner_starts",
      "0021_provider_workspaces",
      "0022_conversations",
      "0023_conversation_executions",
      "0024_private_drafts",
      "0025_private_publications",
      "0026_private_reviews",
      "0027_discussion_actions",
      "0028_chat_projects",
      "0029_archived_chats",
      "0030_side_chats",
      "0030_workspace_environments",
      "0031_environment_instructions",
      "0031_side_chat_models",
      "0032_environment_access",
      "0033_workspace_route",
      "0034_remove_onboarding",
      "0035_side_chat_titles",
      "0036_public_dependencies",
      "0037_analyst_sessions",
      "0038_plugin_connections",
      "0039_plugin_actions",
      "0040_environment_rust_go",
      "0041_chat_files",
      "0042_chat_uploads",
      "0042_subagents",
      "0043_documents",
      "0044_memories",
      "0045_chat_shares",
      "0045_projects",
      "0046_request_suggestions",
      "0047_skills",
      "0048_skill_drafts",
      "0049_automatic_skills",
      "0050_replies_after_push",
      "0051_suggestion_sources",
      "0052_carried_out_proposals",
      "0053_push_within_a_turn",
    ]);
  });

  it("bounds unsent files per user and rejects expired uploads even before cleanup", async () => {
    const user = await seedUser(db, "uploads@example.com");
    const file = { kind: "text" as const, name: "test.txt", text: "draft" };
    const expired = await db.store.uploadChatFile(user.id, file);
    expect(Date.parse(expired.expiresAt)).toBeGreaterThan(Date.now());
    await db.pool.query("UPDATE chat_uploads SET expires_at=now() WHERE id=$1", [expired.id]);
    await rejectsWith(
      db.store.createTask({
        requesterId: user.id,
        requestId: crypto.randomUUID(),
        prompt: "Read",
        title: "Read",
        options: { workflow: "conversation" },
        uploads: { ids: [expired.id], images: false },
        state: { ...initialState(), intent: "ask" },
      }),
      "invalid",
    );
    for (let i = 0; i < 24; i++) await db.store.uploadChatFile(user.id, file);
    await rejectsWith(db.store.uploadChatFile(user.id, file), "invalid");
    await db.store.sweepChatUploads();
    const rows = (
      await db.pool.query("SELECT id FROM chat_uploads WHERE requester_id=$1", [user.id])
    ).rows;
    expect(rows).toHaveLength(24);
    expect(rows).not.toContainEqual({ id: expired.id });
  });

  it("upgrades existing chats and deletes sent previews with their chat", async () => {
    const existing = await createTestDatabase();
    try {
      const { store, pool } = existing;
      const user = await seedUser(existing, "attachments@example.com");
      const task = await store.createTask({
        requesterId: user.id,
        prompt: "Hello",
        title: "Hello",
        options: { workflow: "conversation" },
        state: { ...initialState(), intent: "ask" },
      });
      await store.updateTask(task.id, { status: "completed" });
      const history = await store.listEvents(task.id, 0, 100);
      await pool.query(
        "DROP TABLE chat_files; DELETE FROM schema_migrations WHERE version='0041_chat_files'",
      );
      expect(await migrate(pool)).toEqual(["0041_chat_files"]);
      expect(await store.listEvents(task.id, 0, 100)).toEqual(history);
      expect(await store.messageFiles(task.id, history[0]!.seq)).toBeNull();
      const files = [{ kind: "text" as const, name: "sample.txt", text: "Example" }];
      await store.postMessage(task.id, "Read", "sample", {
        intent: "ask",
        attachment: { kind: "files", files },
      });
      const message = (await store.listEvents(task.id, 0, 100)).find(
        (e) => e.type === "user.message",
      )!;
      expect(await store.messageFiles(task.id, message.seq)).toEqual(files);
      await pool.query(
        "DROP TABLE chat_uploads; DELETE FROM schema_migrations WHERE version='0042_chat_uploads'",
      );
      expect(await migrate(pool)).toEqual(["0042_chat_uploads"]);
      expect(await store.messageFiles(task.id, message.seq)).toEqual(files);
      await store.updateTask(task.id, { status: "completed" });
      await store.deleteTask(task.id);
      expect((await pool.query("SELECT 1 FROM chat_files")).rows).toEqual([]);
    } finally {
      await existing.cleanup();
    }
  });

  it("moves what a push once said for the agent into the answer before it", async () => {
    const existing = await createTestDatabase();
    try {
      const { store, pool } = existing;
      const owner = await seedUser(existing, "upgrade-push@example.com");
      const task = await seedTask(existing, owner.id);
      const offer = { label: "Send now", message: "Send the reply." };
      const push = { id: "p", phase: "published" };
      const said = "Fixed.\n\nOnce this is pushed, I’ll show you a reply to sam’s comment.";
      await store.appendEvent(task.id, "task.completed", { turn: 1, summary: "First." });
      await store.appendEvent(task.id, "task.completed", { turn: 2, summary: said });
      await store.appendEvent(task.id, "publication", { ...push, phase: "pushing" });
      await store.appendEvent(task.id, "publication", {
        ...push,
        proposal: { text: "I’d reply:\n\n> Renamed.", offer },
      });
      await store.appendEvent(task.id, "task.completed", { turn: 3, summary: "Later." });
      const waiting = (awaits: string | null) =>
        pool.query(
          `INSERT INTO plugin_actions(task_id,turn,plugin,connection_id,site,proposal,awaits)
           VALUES($1,2,'github','github','https://github.com','{}',$2)`,
          [task.id, awaits],
        );
      await waiting(crypto.randomUUID());
      await waiting(null);
      await pool.query(
        `ALTER TABLE private_publications DROP COLUMN resumes;
         DELETE FROM schema_migrations WHERE version='0053_push_within_a_turn'`,
      );
      expect(await migrate(pool)).toEqual(["0053_push_within_a_turn"]);
      const events = (await store.listEvents(task.id, 0, 100)).filter(
        (e) => e.type === "task.completed" || e.type === "publication",
      );
      expect(events.map((e) => e.payload)).toEqual([
        { turn: 1, summary: "First." },
        { turn: 2, summary: "Fixed.\n\nI’d reply:\n\n> Renamed.", proposalOffer: offer },
        { ...push, phase: "pushing" },
        push,
        { turn: 3, summary: "Later." },
      ]);
      // What waited for a push has no button that could still send it.
      const { rows } = await pool.query("SELECT status FROM plugin_actions ORDER BY awaits");
      expect(rows).toEqual([{ status: "dismissed" }, { status: "pending" }]);
    } finally {
      await existing.cleanup();
    }
  });

  it("upgrades existing tasks with separate, cascading side history", async () => {
    const existing = await createTestDatabase();
    try {
      const { store, pool } = existing;
      const owner = await seedUser(existing, "upgrade-side@example.com");
      const task = await seedTask(existing, owner.id);
      await pool.query(
        "DROP TABLE side_chat_turns; DELETE FROM schema_migrations WHERE version IN ('0030_side_chats','0031_side_chat_models')",
      );
      expect(await migrate(pool)).toEqual(["0030_side_chats", "0031_side_chat_models"]);
      expect(await store.sideChats.history(task.id)).toEqual({ chats: [], turns: [] });
      const input = {
        chatId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        after: 0,
        question: "Why?",
      };
      const reply = { kind: "answer" as const, text: "Because.", tokens: 15 };
      await store.sideChats.append(task.id, input, reply);
      await pool.query(
        "ALTER TABLE side_chat_turns DROP COLUMN model, DROP COLUMN effort; DELETE FROM schema_migrations WHERE version='0031_side_chat_models'",
      );
      expect(await migrate(pool)).toEqual(["0031_side_chat_models"]);
      expect(await store.sideChats.turns(task.id, input.chatId)).toMatchObject([
        { id: input.id, question: input.question, text: reply.text, model: null, effort: null },
      ]);
      await rejectsWith(store.sideChats.append(task.id, input, reply), "conflict");
      await pool.query("DELETE FROM tasks WHERE id=$1", [task.id]);
      expect(await store.sideChats.turns(task.id, input.chatId)).toEqual([]);
    } finally {
      await existing.cleanup();
    }
  });

  it("preserves existing tasks when upgrading to workspace environments", async () => {
    const existing = await createTestDatabase();
    try {
      const { store, pool } = existing;
      const owner = await seedUser(existing, "upgrade-environments@example.com");
      const task = await seedTask(existing, owner.id);
      await pool.query(
        "ALTER TABLE tasks DROP COLUMN environment, DROP COLUMN project_id CASCADE; DROP TABLE workspace_environments; DELETE FROM schema_migrations WHERE version IN ('0028_chat_projects', '0030_workspace_environments', '0031_environment_instructions', '0032_environment_access', '0036_public_dependencies', '0040_environment_rust_go', '0045_projects')",
      );
      expect(await migrate(pool)).toEqual([
        "0028_chat_projects",
        "0030_workspace_environments",
        "0031_environment_instructions",
        "0032_environment_access",
        "0036_public_dependencies",
        "0040_environment_rust_go",
        "0045_projects",
      ]);
      expect(await store.getTask(task.id)).toEqual(task);
      expect(await store.projects(owner.id)).toEqual([]);
    } finally {
      await existing.cleanup();
    }
  });

  it("preserves existing environment settings through the dependency policy upgrade", async () => {
    const existing = await createTestDatabase();
    try {
      const { store, pool } = existing;
      const owner = await seedUser(existing, "upgrade-access@example.com");
      await pool.query(
        "ALTER TABLE workspace_environments DROP COLUMN dependency_access; DELETE FROM schema_migrations WHERE version IN ('0032_environment_access', '0036_public_dependencies')",
      );
      const repositories = [{ tla: "DEV", repo: "app" }];
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO workspace_environments (requester_id, name, profile, repositories, binding, instructions)
           VALUES ($1, 'Site', 'node', $2, 'original', 'Use pnpm') RETURNING id`,
        [owner.id, JSON.stringify(repositories)],
      );
      expect(await migrate(pool)).toEqual(["0032_environment_access", "0036_public_dependencies"]);
      expect(await store.projects(owner.id)).toEqual([
        {
          id: rows[0]!.id,
          name: "Site",
          profile: "node",
          version: 1,
          repositories,
          instructions: "Use pnpm",
        },
      ]);
      await expect(
        pool.query("UPDATE workspace_environments SET dependency_access='internet'"),
      ).rejects.toMatchObject({ code: "23514" });
    } finally {
      await existing.cleanup();
    }
  });

  it("turns environments and chat folders into projects without losing a chat", async () => {
    const existing = await createTestDatabase();
    try {
      const { store, pool } = existing;
      const ada = await seedUser(existing, "upgrade-projects@example.com");
      const eve = await seedUser(existing, "upgrade-projects-too@example.com");
      await pool.query(`
        ALTER TABLE tasks DROP CONSTRAINT tasks_project_id_fkey;
        CREATE TABLE chat_projects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          requester_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE, name text NOT NULL);
        ALTER TABLE tasks ADD CONSTRAINT tasks_project_id_fkey
          FOREIGN KEY (project_id) REFERENCES chat_projects (id) ON DELETE SET NULL;
        DELETE FROM schema_migrations WHERE version='0045_projects'`);
      const environment = async (user: string, name: string) => {
        const { rows } = await pool.query<{ id: string }>(
          `INSERT INTO workspace_environments (requester_id, name, profile, repositories, binding, instructions, version)
           VALUES ($1, $2, 'node', '[{"tla":"DEV","repo":"app"}]', 'original', 'Use pnpm', 3) RETURNING id`,
          [user, name],
        );
        return rows[0]!.id;
      };
      const folder = async (user: string, name: string) => {
        const { rows } = await pool.query<{ id: string }>(
          "INSERT INTO chat_projects (requester_id, name) VALUES ($1, $2) RETURNING id",
          [user, name],
        );
        return rows[0]!.id;
      };
      const chat = async (user: string, environment: string | null, folder: string | null) => {
        const { id } = await seedTask(existing, user);
        const launched = environment && JSON.stringify({ id: environment, name: "As it was" });
        await pool.query("UPDATE tasks SET environment=$2, project_id=$3 WHERE id=$1", [
          id,
          launched,
          folder,
        ]);
        return id;
      };
      const site = await environment(ada.id, "Site");
      const notes = await folder(ada.id, "Notes");
      const sameName = await folder(ada.id, "site");
      const theirs = await folder(eve.id, "Site");
      const gone = "00000000-0000-4000-8000-000000000000";
      const chats = {
        launched: await chat(ada.id, site, null),
        filed: await chat(ada.id, null, notes),
        merged: await chat(ada.id, null, sameName),
        both: await chat(ada.id, site, notes),
        orphaned: await chat(ada.id, gone, null),
        loose: await chat(ada.id, null, null),
        theirs: await chat(eve.id, null, theirs),
      };
      expect(await migrate(pool)).toEqual(["0045_projects"]);

      const repositories = [{ tla: "DEV", repo: "app" }];
      const empty = { profile: "auto", version: 1, repositories: [] };
      expect(await store.projects(ada.id)).toEqual([
        { ...empty, id: notes, name: "Notes" },
        {
          id: site,
          name: "Site",
          profile: "node",
          version: 3,
          repositories,
          instructions: "Use pnpm",
        },
      ]);
      expect(await store.projects(eve.id)).toEqual([{ ...empty, id: theirs, name: "Site" }]);
      const belongs = Object.fromEntries(
        await Promise.all(
          Object.entries(chats).map(async ([key, id]) => [
            key,
            (await store.getTask(id))?.projectId,
          ]),
        ),
      ) as Record<string, string | undefined>;
      expect(belongs).toEqual({
        launched: site,
        filed: notes,
        merged: site,
        both: site,
        orphaned: undefined,
        loose: undefined,
        theirs,
      });
      // A folder's project launches like one that was made without repositories.
      const next = await store.createTask({
        requesterId: ada.id,
        projectId: notes,
        prompt: "Go on",
        title: "Go on",
        options: { workflow: "conversation" },
      });
      expect(next).toMatchObject({ projectId: notes, environment: { profile: "auto" } });
      await store.deleteProject(ada.id, notes, 1);
      expect(await store.getTask(chats.filed)).not.toHaveProperty("projectId");
    } finally {
      await existing.cleanup();
    }
  });

  it("keeps existing tasks listed when upgrading to archiving", async () => {
    const existing = await createTestDatabase();
    try {
      const { store, pool } = existing;
      const owner = await seedUser(existing, "upgrade-archive@example.com");
      const task = await seedTask(existing, owner.id);
      await pool.query(
        "DROP TRIGGER task_archive_update ON tasks; ALTER TABLE tasks DROP COLUMN archived_at; DELETE FROM schema_migrations WHERE version='0029_archived_chats'",
      );
      expect(await migrate(pool)).toEqual(["0029_archived_chats"]);
      expect((await store.getTask(task.id))?.archivedAt).toBeUndefined();
      expect((await store.listTasksForUser(owner.id, { limit: 10 })).map((t) => t.id)).toEqual([
        task.id,
      ]);
    } finally {
      await existing.cleanup();
    }
  });

  it("preserves existing chats on upgrade and new chats when their project is deleted", async () => {
    const existing = await createTestDatabase();
    try {
      const { store, pool } = existing;
      const owner = await seedUser(existing, "projects@example.com");
      const input = {
        requesterId: owner.id,
        title: "Hello",
        prompt: "Hello",
        state: initialState(),
        options: { workflow: "conversation" as const },
      };
      const chat = await store.createTask(input);
      await pool.query(
        "DROP TRIGGER chat_project_update ON tasks; ALTER TABLE tasks DROP COLUMN project_id; DELETE FROM schema_migrations WHERE version IN ('0028_chat_projects', '0045_projects')",
      );
      expect(await migrate(pool)).toEqual(["0028_chat_projects", "0045_projects"]);
      const project = await store.saveChatProject(owner.id, { name: "Launch" });
      expect((await store.getTask(chat.id))?.projectId).toBeUndefined();
      const grouped = await store.createTask({ ...input, projectId: project.id });
      expect(grouped.projectId).toBe(project.id);
      await store.deleteChatProject(owner.id, project.id);
      expect(await store.getTask(chat.id)).toEqual(chat);
      expect(await store.getTask(grouped.id)).toEqual({ ...grouped, projectId: undefined });
      expect(await store.listEvents(chat.id, 0, 10)).toMatchObject([{ type: "task.created" }]);
      expect(await store.listEvents(grouped.id, 0, 10)).toMatchObject([{ type: "task.created" }]);
    } finally {
      await existing.cleanup();
    }
  });

  it("can upgrade a database that already has the provider index", async () => {
    const existing = await createTestDatabase();
    try {
      await existing.pool.query(
        "DELETE FROM schema_migrations WHERE version='0021_provider_workspaces'",
      );
      expect(await migrate(existing.pool)).toEqual(["0021_provider_workspaces"]);
    } finally {
      await existing.cleanup();
    }
  });

  it("upgrades an existing GitLab workspace and keeps each provider independent", async () => {
    const existing = await createTestDatabase();
    try {
      const { pool, store } = existing;
      const user = await seedUser(existing, "workspace17@example.com");
      await pool.query(`DROP INDEX tlas_owner_provider_key;
        CREATE UNIQUE INDEX tlas_owner_key ON tlas(owner_user_id) WHERE owner_user_id IS NOT NULL;
        DELETE FROM schema_migrations WHERE version='0021_provider_workspaces'`);
      await pool.query(
        `INSERT INTO tlas(key,name,owner_user_id,settings) VALUES ('gitlab','GitLab',$1,'{"scmProvider":"gitlab"}')`,
        [user.id],
      );
      expect(await migrate(pool)).toEqual(["0021_provider_workspaces"]);
      for (const [provider, name] of [
        ["github", "one"],
        ["gitlab", "one"],
        ["github", "two"],
      ] as const) {
        await store.syncWorkspace({
          userId: user.id,
          provider,
          key: provider,
          name: provider,
          append: provider === "github",
          repos: [{ name, slug: "me/" + name, description: "", defaultBranch: "main" }],
        });
      }
      expect(
        (await store.listReposForUser(user.id)).map((r) => r.tlaKey + "/" + r.name).sort(),
      ).toEqual(["github/one", "github/two", "gitlab/one"]);
    } finally {
      await existing.cleanup();
    }
  });

  it("preserves queued tasks and their queue time when upgrading from 0019", async () => {
    const existing = await createTestDatabase();
    try {
      const { pool, store } = existing;
      await pool.query(`DROP FUNCTION reset_runner_start() CASCADE;
        ALTER TABLE tasks DROP COLUMN dispatch_id, DROP COLUMN dispatch_until, DROP COLUMN queued_at;
        DELETE FROM schema_migrations WHERE version='0020_runner_starts'`);
      const user = await seedUser(existing, "before-starts@example.com");
      const task = await seedTask(existing, user.id);
      expect(await migrate(pool)).toEqual(["0020_runner_starts"]);
      await store.updateTask(task.id, { title: "A new title" });
      expect((await store.queueSnapshot(1)).queued).toEqual([
        { id: task.id, queuedAt: task.updatedAt },
      ]);
      expect((await store.claimNextTask("runner", 5000))?.id).toBe(task.id);
    } finally {
      await existing.cleanup();
    }
  });

  it("keeps earlier questions answerable when adding clarifications", async () => {
    const existing = await createTestDatabase();
    try {
      const { pool, store } = existing;
      await pool.query(`ALTER TABLE input_requests DROP CONSTRAINT input_requests_kind_check;
        ALTER TABLE input_requests ADD CONSTRAINT input_requests_kind_check
          CHECK (kind IN ('repo_confirmation','pr_confirmation','escalation'));
        DELETE FROM schema_migrations WHERE version='0019_clarification'`);
      const user = await seedUser(existing, "clarify@example.com");
      const task = await seedTask(existing, user.id);
      const old = await store.requestInput(task.id, {
        kind: "repo_confirmation",
        question: "Which repo?",
        options: [],
        details: null,
      });
      expect(await migrate(pool)).toEqual(["0019_clarification"]);
      await store.answerInput(task.id, old.id, { text: "PAY/ledger" });
      const next = await store.requestInput(task.id, {
        kind: "clarification",
        question: "Which part?",
        options: [],
        details: null,
      });
      expect(await store.getPendingInput(task.id)).toEqual(next);
    } finally {
      await existing.cleanup();
    }
  });

  it("backfills Jira people and one assigned issue when upgrading from 0017", async () => {
    const existing = await createTestDatabase();
    try {
      const { pool } = existing;
      await pool.query(`DROP FUNCTION jira_add_person() CASCADE;
        DROP TABLE jira_comments, jira_issues, jira_people;
        DELETE FROM schema_migrations WHERE version='0018_jira_demo'`);
      const user = await seedUser(existing, "old@example.com");
      expect(await migrate(pool)).toEqual(["0018_jira_demo"]);
      await seedUser(existing, "old@example.com");
      expect(
        (await pool.query("SELECT status FROM jira_issues WHERE assignee=$1", [user.id])).rows,
      ).toEqual([{ status: "Ready" }]);
    } finally {
      await existing.cleanup();
    }
  });

  it("keeps existing sign-ins and tasks when upgrading from 0016", async () => {
    const existing = await createTestDatabase();
    try {
      const { pool, store } = existing;
      await pool.query(`ALTER TABLE api_tokens DROP COLUMN mcp_expires_at;
        DROP TABLE task_submissions;
        DELETE FROM schema_migrations WHERE version='0017_agent_intake'`);
      const user = await seedUser(existing, "intake@example.com");
      await store.createApiToken({ userId: user.id, name: "existing", tokenHash: "before" });
      const task = await seedTask(existing, user.id);
      expect(await migrate(pool)).toEqual(["0017_agent_intake"]);
      expect(await store.getTask(task.id)).toEqual(task);
      expect(await store.findUserByTokenHash("before")).toMatchObject({ id: user.id });
      expect(await store.findUserByTokenHash("before", true)).toBeNull();
      expect(await store.listMcpTokens(user.id)).toEqual([]);
    } finally {
      await existing.cleanup();
    }
  });

  it("upgrades idle workspaces from 0015 and gives each new turn its own extension budget", async () => {
    const existing = await createTestDatabase();
    try {
      const { pool, store } = existing;
      await pool.query(`ALTER TABLE tasks DROP COLUMN warm_extensions,DROP COLUMN warm_runner_id;
        DELETE FROM schema_migrations WHERE version='0016_workspace_extensions'`);
      const user = await seedUser(existing, "warm16@example.com");
      const task = await seedTask(existing, user.id);
      await pool.query(
        `UPDATE tasks SET status='completed',warm_worker='original',
        warm_until=now()+interval '5 seconds',warm_expires_at=date_trunc('milliseconds',now()+interval '10 seconds') WHERE id=$1`,
        [task.id],
      );
      expect(await migrate(pool)).toEqual(["0016_workspace_extensions"]);
      for (let i = 1; i <= 3; i++) {
        const deadline = (await store.getTask(task.id))!.warmExpiresAt!;
        const results = await Promise.allSettled([
          store.extendWorkspace(task.id, deadline),
          store.extendWorkspace(task.id, deadline),
        ]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const extended = await store.getTask(task.id);
        expect(extended?.warmExtensions).toBe(i);
        expect(Date.parse(extended!.warmExpiresAt!)).toBe(Date.parse(deadline) + 60000);
        await pool.query(
          `UPDATE tasks SET warm_expires_at=date_trunc('milliseconds',now()+interval '10 seconds') WHERE id=$1`,
          [task.id],
        );
      }
      const last = (await store.getTask(task.id))!.warmExpiresAt!;
      await expect(store.extendWorkspace(task.id, last)).rejects.toMatchObject({
        code: "conflict",
      });
      await store.postMessage(task.id, "another turn");
      await store.grantWarmTask(task.id);
      expect(await store.pollWarmTask(task.id, "original", 5000, 1, true)).toBe("claimed");
      await store.updateTask(task.id, { status: "completed" });
      await store.pollWarmTask(task.id, "original", 5000, 300000, true, "container-id");
      expect(await store.getTask(task.id)).toMatchObject({
        warmExtensions: 0,
        warmRunnerId: "container-id",
      });
    } finally {
      await existing.cleanup();
    }
  });

  it("adds the display deadline to an existing reservation from 0014", async () => {
    const existing = await createTestDatabase();
    try {
      const { pool, store } = existing;
      await pool.query(`ALTER TABLE tasks DROP COLUMN warm_expires_at CASCADE;
        DELETE FROM schema_migrations WHERE version='0015_workspace_deadline'`);
      const user = await seedUser(existing, "warm15@example.com");
      const task = await seedTask(existing, user.id);
      await pool.query(
        `UPDATE tasks SET status='completed',warm_worker='original',
        warm_until=now()+interval '10 seconds' WHERE id=$1`,
        [task.id],
      );
      expect(await migrate(pool)).toEqual(["0015_workspace_deadline"]);
      expect((await store.getTask(task.id))?.warmExpiresAt).toBeUndefined();
      expect(await store.pollWarmTask(task.id, "original", 5000, 60000, true)).toBe("idle");
      expect((await store.getTask(task.id))?.warmExpiresAt).toBeDefined();
      await store.trimWarmRunners(0, 1);
      expect((await store.getTask(task.id))?.warmExpiresAt).toBeUndefined();
    } finally {
      await existing.cleanup();
    }
  });

  it("upgrades queued tasks from 0013 and falls back when a warm runner disappears", async () => {
    const existing = await createTestDatabase();
    try {
      const { pool, store } = existing;
      await pool.query(`DROP FUNCTION reserve_warm_runner() CASCADE;
        ALTER TABLE tasks DROP COLUMN warm_worker, DROP COLUMN warm_until, DROP COLUMN warm_granted;
        DELETE FROM schema_migrations WHERE version='0014_warm_runners'`);
      const user = await seedUser(existing, "warm@example.com");
      const task = await seedTask(existing, user.id);
      expect(await migrate(pool)).toEqual(["0014_warm_runners"]);
      expect((await store.claimNextTask("warm", 5000, true))?.id).toBe(task.id);
      await store.updateTask(task.id, { status: "failed" });
      expect(await store.holdsLease(task.id, "warm")).toBe(false);
      expect(await store.holdsLease(task.id, "warm", true)).toBe(true);
      await store.postMessage(task.id, "try again");
      expect(await store.claimNextTask("cold", 5000)).toBeNull();
      expect(await store.pollWarmTask(task.id, "other", 5000, 5000)).toBe("gone");
      expect(await store.grantWarmTask(task.id)).toBe(true);
      await pool.query("UPDATE tasks SET warm_until = now() - interval '1 second'");
      expect(await store.pollWarmTask(task.id, "warm", 5000, 5000)).toBe("gone");
      expect((await store.claimNextTask("cold", 5000))?.id).toBe(task.id);
    } finally {
      await existing.cleanup();
    }
  });

  it("caps idle workspaces and never evicts a follow-up with an allocated slot", async () => {
    await drainQueue();
    const user = await seedUser(db, "retention@example.com");
    const park = async (worker: string) => {
      const task = await seedTask(db, user.id);
      expect((await db.store.claimNextTask(worker, 5000, true))?.id).toBe(task.id);
      await db.store.updateTask(task.id, { status: "completed" });
      return task.id;
    };
    const first = await park("first");
    const second = await park("second");
    await db.store.trimWarmRunners(1, 4);
    expect(await db.store.holdsLease(first, "first", true)).toBe(false);
    expect(await db.store.holdsLease(second, "second", true)).toBe(true);
    await db.store.postMessage(second, "continue");
    expect(await db.store.grantWarmTask(second)).toBe(true);
    await db.store.trimWarmRunners(0, 1);
    expect(await db.store.pollWarmTask(second, "second", 5000, 5000)).toBe("claimed");
    await db.store.updateTask(second, { status: "completed" });
    await db.store.trimWarmRunners(0, 1);
    expect(await db.store.pollWarmTask(second, "second", 5000, 5000)).toBe("gone");
  });

  it("removes the obsolete completion flag without losing existing accounts", async () => {
    const existing = await createTestDatabase();
    try {
      await existing.pool
        .query(`ALTER TABLE users ADD COLUMN onboarding_completed boolean NOT NULL DEFAULT true;
        DELETE FROM schema_migrations WHERE version='0034_remove_onboarding'`);
      const user = await seedUser(existing, "existing@example.com");
      expect(await migrate(existing.pool)).toEqual(["0034_remove_onboarding"]);
      expect(await existing.store.getUser(user.id)).toEqual(user);
      const result = await existing.pool.query("SELECT * FROM users WHERE id = $1", [user.id]);
      expect(result.rows[0]).not.toHaveProperty("onboarding_completed");
    } finally {
      await existing.cleanup();
    }
  });

  it("upgrades existing tasks from 0011 and reads only the latest row activity", async () => {
    const existing = await createTestDatabase();
    try {
      await existing.pool.query(`DROP FUNCTION notify_task_update() CASCADE;
        DROP INDEX task_activity_idx,tasks_recent_idx,tasks_active_idx;
        DELETE FROM schema_migrations WHERE version='0012_task_updates'`);
      const user = await seedUser(existing, "upgrade12@example.com");
      const task = await seedTask(existing, user.id);
      const add = existing.store.appendEvent.bind(existing.store, task.id);
      await add("step.started", { step: "implement" });
      await add("step.started", { step: "review" });
      await add("agent.tool", { tool: "test" });
      await add("agent.tool", { phase: "finished", outputTail: "ignored" });
      await add("task.log", { kind: "sandbox.stats", memUsedMb: 50 });
      await add("task.log", { message: "ignored" });
      expect(await migrate(existing.pool)).toEqual(["0012_task_updates"]);
      expect((await existing.store.listTaskActivity([task.id])).map((e) => e.payload)).toEqual([
        { step: "review" },
        { tool: "test" },
        { kind: "sandbox.stats", memUsedMb: 50 },
      ]);
      const seen: string[] = [];
      const off = await existing.store.onTaskChange((n) => {
        if (n && "id" in n) seen.push(n.id);
      });
      await existing.pool.query("BEGIN; UPDATE tasks SET status='running'; ROLLBACK");
      await existing.store.deleteTask(task.id);
      await waitFor(() => seen.length > 0);
      await off();
      expect(seen).toEqual([task.id]);
    } finally {
      await existing.cleanup();
    }
  });

  it("upgrades 0010 without opting existing accounts into automation", async () => {
    const existing = await createTestDatabase();
    try {
      await existing.pool.query(
        "DROP TABLE suggestion_automation,suggestion_starts; DELETE FROM schema_migrations WHERE version='0011_suggestion_automation'",
      );
      const user = await seedUser(existing, "existing@example.com");
      expect(await migrate(existing.pool)).toEqual(["0011_suggestion_automation"]);
      expect(
        (
          await existing.pool.query("SELECT 1 FROM suggestion_automation WHERE user_id=$1", [
            user.id,
          ])
        ).rows,
      ).toEqual([]);
    } finally {
      await existing.cleanup();
    }
  });

  it("adds suggestion dismissals to a populated 0008 database", async () => {
    const existing = await createTestDatabase();
    try {
      // Both additions are independent tables. Remove them and their migration records.
      await existing.pool.query(
        `DROP TABLE suggestion_dismissals, suggestion_check_dismissals;
         DELETE FROM schema_migrations WHERE version IN ('0009_suggestion_dismissals', '0010_check_dismissals')`,
      );
      const user = await seedUser(existing, "upgrade@example.com");
      const task = await seedTask(existing, user.id);
      expect(await migrate(existing.pool)).toEqual([
        "0009_suggestion_dismissals",
        "0010_check_dismissals",
      ]);
      expect(await existing.store.getTaskForUser(task.id, user.id)).toEqual(task);
      expect((await existing.pool.query("SELECT 1 FROM suggestion_dismissals")).rows).toEqual([]);
    } finally {
      await existing.cleanup();
    }
  });

  it("keeps existing comment dismissals when adding check dismissals to 0009", async () => {
    const existing = await createTestDatabase();
    try {
      await existing.pool.query(
        "DROP TABLE suggestion_check_dismissals; DELETE FROM schema_migrations WHERE version = '0010_check_dismissals'",
      );
      const user = await seedUser(existing, "check-upgrade@example.com");
      await existing.pool.query(
        "INSERT INTO suggestion_dismissals(user_id,project,mr_number,note_id) VALUES ($1,'acme/app',1,18)",
        [user.id],
      );
      expect(await migrate(existing.pool)).toEqual(["0010_check_dismissals"]);
      expect(
        (
          await existing.pool.query(
            "SELECT project FROM suggestion_dismissals WHERE user_id=$1 AND mr_number=1 AND note_id=18",
            [user.id],
          )
        ).rows,
      ).toEqual([{ project: "acme/app" }]);
    } finally {
      await existing.cleanup();
    }
  });

  it("says how the database's schema differs from this code's, and changes nothing", async () => {
    expect(await compareSchema(db.pool)).toEqual({ missing: [], unknown: [] });
    const fresh = await createTestDatabase();
    try {
      await fresh.pool.query(
        "DELETE FROM schema_migrations WHERE version = '0005_settings'; INSERT INTO schema_migrations (version) VALUES ('9999_later')",
      );
      expect(await compareSchema(fresh.pool)).toEqual({
        missing: ["0005_settings"],
        unknown: ["9999_later"],
      });
      await fresh.pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      const empty = await compareSchema(fresh.pool);
      expect(empty.missing).toContain("0001_init");
      expect(empty.unknown).toEqual([]);
      const { rows } = await fresh.pool.query("SELECT to_regclass('schema_migrations') AS t");
      expect(rows).toEqual([{ t: null }]);
    } finally {
      await fresh.cleanup();
    }
  });

  it("concurrent migrators do not race", async () => {
    const fresh = await createTestDatabase();
    try {
      await fresh.pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      const results = await Promise.all([
        migrate(fresh.pool),
        migrate(fresh.pool),
        migrate(fresh.pool),
      ]);
      expect(results.flat()).toEqual([
        "0001_init",
        "0002_conversations",
        "0003_transcripts_json",
        "0004_accounts",
        "0005_settings",
        "0006_runners",
        "0007_runner_samples",
        "0008_runner_history",
        "0009_suggestion_dismissals",
        "0010_check_dismissals",
        "0011_suggestion_automation",
        "0012_task_updates",
        "0013_onboarding",
        "0014_warm_runners",
        "0015_workspace_deadline",
        "0016_workspace_extensions",
        "0017_agent_intake",
        "0018_jira_demo",
        "0019_clarification",
        "0020_runner_starts",
        "0021_provider_workspaces",
        "0022_conversations",
        "0023_conversation_executions",
        "0024_private_drafts",
        "0025_private_publications",
        "0026_private_reviews",
        "0027_discussion_actions",
        "0028_chat_projects",
        "0029_archived_chats",
        "0030_side_chats",
        "0030_workspace_environments",
        "0031_environment_instructions",
        "0031_side_chat_models",
        "0032_environment_access",
        "0033_workspace_route",
        "0034_remove_onboarding",
        "0035_side_chat_titles",
        "0036_public_dependencies",
        "0037_analyst_sessions",
        "0038_plugin_connections",
        "0039_plugin_actions",
        "0040_environment_rust_go",
        "0041_chat_files",
        "0042_chat_uploads",
        "0042_subagents",
        "0043_documents",
        "0044_memories",
        "0045_chat_shares",
        "0045_projects",
        "0046_request_suggestions",
        "0047_skills",
        "0048_skill_drafts",
        "0049_automatic_skills",
        "0050_replies_after_push",
        "0051_suggestion_sources",
        "0052_carried_out_proposals",
        "0053_push_within_a_turn",
      ]);
    } finally {
      await fresh.cleanup();
    }
  });

  it("runs a task through its lifecycle with the right events", async () => {
    await drainQueue();
    const user = await seedUser(db, "life@example.com");
    const created = await seedTask(db, user.id, "life");
    expect(created).toMatchObject({ status: "queued", phase: "resolve", attempts: 0 });

    const claimed = await db.store.claimNextTask("w1", 60_000);
    expect(claimed?.id).toBe(created.id);
    expect(claimed?.status).toBe("running");
    expect(claimed?.startedAt).not.toBeNull();

    expect(await db.store.heartbeat(created.id, "w1", 60_000)).toEqual({
      owned: true,
      cancelRequested: false,
    });
    expect((await db.store.heartbeat(created.id, "other", 60_000)).owned).toBe(false);
    expect(await db.store.holdsLease(created.id, "w1")).toBe(true);
    expect(await db.store.holdsLease(created.id, "other")).toBe(false);
    expect(await db.store.holdsLease("not-a-task-id", "w1")).toBe(false);

    const updated = await db.store.updateTask(created.id, {
      phase: "implement",
      title: "renamed",
      state: { step: 2 },
    });
    expect(updated).toMatchObject({ phase: "implement", title: "renamed", state: { step: 2 } });
    expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime());

    const done = await db.store.updateTask(created.id, {
      status: "completed",
      phase: "done",
      result: { kind: "no_changes", reason: "nothing to do" },
    });
    expect(done.status).toBe("completed");
    expect(done.finishedAt).not.toBeNull();
    expect(done.startedAt?.getTime()).toBe(claimed?.startedAt?.getTime());
    expect((await db.store.heartbeat(created.id, "w1", 1000)).owned).toBe(false);
    expect(await db.store.holdsLease(created.id, "w1")).toBe(false);

    await db.store.appendEvent(created.id, "task.completed", {});
    const events = await db.store.listEvents(created.id, 0, 100);
    expect(events.map((e) => e.type)).toEqual(["task.created", "task.status", "task.completed"]);
    expect(events[1]?.payload).toEqual({ status: "running" });
    const later = await db.store.listEvents(created.id, events[1]!.seq, 100);
    expect(later.map((e) => e.type)).toEqual(["task.completed"]);
    await rejectsWith(db.store.updateTask("00000000-0000-0000-0000-000000000000", {}), "not_found");
  });

  it("updateTask does not clobber cancel_requested", async () => {
    await drainQueue();
    const user = await seedUser(db, "clobber@example.com");
    const task = await seedTask(db, user.id);
    await db.store.claimNextTask("w", 60_000);
    expect((await db.store.requestCancel(task.id)).cancelRequested).toBe(true);
    const after = await db.store.updateTask(task.id, { phase: "review" });
    expect(after.cancelRequested).toBe(true);
    expect(await db.store.heartbeat(task.id, "w", 1000)).toEqual({
      owned: true,
      cancelRequested: true,
    });
  });

  it("never hands the same task to two concurrent claimers", async () => {
    await drainQueue();
    const user = await seedUser(db, "race@example.com");
    for (let i = 0; i < 5; i++) await seedTask(db, user.id, `race${i}`);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => db.store.claimNextTask(`w${i}`, 60_000)),
    );
    const ids = results.filter((t) => t !== null).map((t) => t.id);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });

  it("claims oldest first", async () => {
    await drainQueue();
    const user = await seedUser(db, "order@example.com");
    const first = await seedTask(db, user.id, "first");
    await seedTask(db, user.id, "second");
    expect((await db.store.claimNextTask("w", 1000))?.id).toBe(first.id);
  });

  it("claims a task while a row that refers to it is being written", async () => {
    await drainQueue();
    const user = await seedUser(db, "writing@example.com");
    const task = await seedTask(db, user.id, "being written about");
    // An event insert not yet committed, as when a dispatcher notes a runner's start.
    const writer = await db.pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query(
        "INSERT INTO task_events (task_id, type, payload) VALUES ($1, 'task.log', '{}')",
        [task.id],
      );
      expect((await db.store.claimNextTask("w", 60_000))?.id).toBe(task.id);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
  });

  it("shows the queue without claiming: who waits, since when, and how many run", async () => {
    await drainQueue();
    const user = await seedUser(db, "snapshot@example.com");
    const first = await seedTask(db, user.id, "first");
    const second = await seedTask(db, user.id, "second");
    const before = await db.store.queueSnapshot(10);
    expect(before.queued.map((task) => task.id)).toEqual([first.id, second.id]);
    expect((await db.store.queueSnapshot(1)).queued).toHaveLength(1);

    await db.store.claimNextTask("w", 60_000);
    const during = await db.store.queueSnapshot(10);
    expect(during.queued.map((task) => task.id)).toEqual([second.id]);
    expect(during.running).toBe(before.running + 1);

    // Back in the queue, the same task carries a new time.
    await sleep(5);
    await db.store.updateTask(first.id, { status: "queued" });
    const again = (await db.store.queueSnapshot(10)).queued.find((task) => task.id === first.id)!;
    expect(again.queuedAt.getTime()).toBeGreaterThan(before.queued[0]!.queuedAt.getTime());
  });

  it("requestInput / answerInput round trip", async () => {
    await drainQueue();
    const user = await seedUser(db, "input@example.com");
    const task = await seedTask(db, user.id);
    await db.store.claimNextTask("w", 60_000);

    const input = await db.store.requestInput(task.id, {
      kind: "repo_confirmation",
      question: "Which repo?",
      options: [{ id: "a", label: "A" }],
      details: { candidates: ["a"] },
    });
    expect(input).toMatchObject({ status: "pending", answer: null });
    const waiting = (await db.store.getTask(task.id))!;
    expect(waiting.status).toBe("awaiting_input");
    expect((await db.store.getPendingInput(task.id))?.id).toBe(input.id);
    expect((await db.store.heartbeat(task.id, "w", 1000)).owned).toBe(false);

    await rejectsWith(
      db.store.requestInput(task.id, {
        kind: "escalation",
        question: "?",
        options: [],
        details: null,
      }),
      "conflict",
    );

    const answered = await db.store.answerInput(task.id, input.id, { choice: "a" });
    expect(answered).toMatchObject({ status: "answered", answer: { choice: "a" } });
    expect(answered.answeredAt).not.toBeNull();
    expect((await db.store.getTask(task.id))?.status).toBe("queued");
    expect(await db.store.getPendingInput(task.id)).toBeNull();
    expect((await db.store.latestAnswer(task.id, "repo_confirmation"))?.answer).toEqual({
      choice: "a",
    });
    expect(await db.store.latestAnswer(task.id, "escalation")).toBeNull();

    const events = await db.store.listEvents(task.id, 0, 100);
    const requested = events.find((e) => e.type === "input.requested");
    expect(requested?.payload).toEqual({
      inputId: input.id,
      kind: "repo_confirmation",
      question: "Which repo?",
      options: [{ id: "a", label: "A" }],
    });
    expect(events.find((e) => e.type === "input.answered")?.payload).toEqual({
      inputId: input.id,
      kind: "repo_confirmation",
      answer: { choice: "a" },
    });
  });

  it("answerInput rejects unknown, repeated and mismatched requests", async () => {
    await drainQueue();
    const user = await seedUser(db, "conflict@example.com");
    const task = await seedTask(db, user.id);
    await db.store.claimNextTask("w", 60_000);
    const input = await db.store.requestInput(task.id, {
      kind: "escalation",
      question: "?",
      options: [],
      details: null,
    });
    await rejectsWith(
      db.store.answerInput(task.id, "00000000-0000-0000-0000-000000000000", {}),
      "not_found",
    );
    const other = await seedTask(db, user.id, "other");
    await rejectsWith(db.store.answerInput(other.id, input.id, {}), "not_found");
    await db.store.answerInput(task.id, input.id, { text: "go" });
    await rejectsWith(db.store.answerInput(task.id, input.id, { text: "again" }), "conflict");
  });

  it("answers and cancels the same waiting task at once without a deadlock", async () => {
    await drainQueue();
    const user = await seedUser(db, "race@example.com");
    const task = await seedTask(db, user.id);
    await db.store.claimNextTask("w", 60_000);
    const input = await db.store.requestInput(task.id, {
      kind: "escalation",
      question: "?",
      options: [],
      details: null,
    });
    const waiting = async (count: number) => {
      const { rows } = await db.pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      return Number(rows[0]!.n) >= count;
    };
    const until = async (count: number) => {
      const deadline = Date.now() + 3000;
      while (!(await waiting(count))) {
        if (Date.now() > deadline) throw new Error("timed out waiting for a lock wait");
        await sleep(20);
      }
    };
    // Hold the task so that the cancel queues first, then the answer behind it.
    const holder = await db.pool.connect();
    await holder.query("BEGIN");
    await holder.query("SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE", [task.id]);
    const cancel = db.store.requestCancel(task.id).then(
      () => "cancelled",
      (error: unknown) => error,
    );
    await until(1);
    const answer = db.store.answerInput(task.id, input.id, { text: "go" }).then(
      () => "answered",
      (error: unknown) => error,
    );
    await sleep(200);
    await holder.query("ROLLBACK");
    holder.release();

    expect(await cancel).toBe("cancelled");
    const answered = await answer;
    expect(answered).toBeInstanceOf(StoreError);
    expect((answered as StoreError).code).toBe("conflict");
    expect((await db.store.getTask(task.id))?.status).toBe("cancelled");
  });

  it("deleteTask removes a stopped task and its history, and refuses a running one", async () => {
    await drainQueue();
    const user = await seedUser(db, "delete@example.com");

    const done = await seedTask(db, user.id, "done");
    await db.store.appendEvent(done.id, "task.log", { message: "kept until deleted" });
    await db.store.saveCheckpoint(done.id, { baseSha: "abc", patch: "diff" });
    await db.store.requestCancel(done.id);
    await db.store.deleteTask(done.id);
    expect(await db.store.getTask(done.id)).toBeNull();
    expect(await db.store.listEvents(done.id, 0, 10)).toEqual([]);
    expect(await db.store.loadCheckpoint(done.id)).toBeNull();
    await rejectsWith(db.store.deleteTask(done.id), "not_found");

    const running = await seedTask(db, user.id, "running");
    await db.store.claimNextTask("w", 60_000);
    await rejectsWith(db.store.deleteTask(running.id), "conflict");
    expect(await db.store.getTask(running.id)).not.toBeNull();
  });

  it("setArchived takes a stopped task out of the lists and brings it back, keeping everything", async () => {
    await drainQueue();
    const user = await seedUser(db, "archive@example.com");
    const listed = async (archived?: boolean) =>
      (await db.store.listTasksForUser(user.id, { limit: 10, ...(archived && { archived }) })).map(
        (task) => task.id,
      );

    const done = await seedTask(db, user.id, "done");
    await db.store.requestCancel(done.id);
    const seen: string[] = [];
    const off = await db.store.onTaskChange((n) => {
      if (n && "id" in n) seen.push(n.id);
    });
    const archived = await db.store.setArchived(done.id, true);
    expect(archived.archivedAt).toBeInstanceOf(Date);
    // Others looking at the lists hear that it left.
    await waitFor(() => seen.includes(done.id));
    await off();
    expect(await listed()).toEqual([]);
    expect(await listed(true)).toEqual([done.id]);
    expect((await db.store.getTask(done.id))?.status).toBe("cancelled");
    expect((await db.store.listEvents(done.id, 0, 10)).length).toBeGreaterThan(0);
    // Asking again changes nothing.
    expect((await db.store.setArchived(done.id, true)).archivedAt).toEqual(archived.archivedAt);

    expect((await db.store.setArchived(done.id, false)).archivedAt).toBeUndefined();
    expect(await listed()).toEqual([done.id]);
    expect(await listed(true)).toEqual([]);

    const running = await seedTask(db, user.id, "running");
    await db.store.claimNextTask("w", 60_000);
    await rejectsWith(db.store.setArchived(running.id, true), "conflict");
    await rejectsWith(db.store.setArchived(crypto.randomUUID(), true), "not_found");
  });

  it("requestCancel handles queued, awaiting, running and terminal tasks", async () => {
    await drainQueue();
    const user = await seedUser(db, "cancel@example.com");

    const queued = await seedTask(db, user.id, "queued");
    const cancelledQueued = await db.store.requestCancel(queued.id);
    expect(cancelledQueued.status).toBe("cancelled");
    expect(cancelledQueued.finishedAt).not.toBeNull();
    expect((await db.store.listEvents(queued.id, 0, 10)).map((e) => e.type)).toEqual([
      "task.created",
      "task.cancelled",
    ]);
    expect(await db.store.claimNextTask("w", 1000)).toBeNull();
    expect((await db.store.requestCancel(queued.id)).status).toBe("cancelled");

    const waiting = await seedTask(db, user.id, "waiting");
    await db.store.claimNextTask("w", 60_000);
    const input = await db.store.requestInput(waiting.id, {
      kind: "escalation",
      question: "?",
      options: [],
      details: null,
    });
    expect((await db.store.requestCancel(waiting.id)).status).toBe("cancelled");
    expect(await db.store.getPendingInput(waiting.id)).toBeNull();
    await rejectsWith(db.store.answerInput(waiting.id, input.id, {}), "conflict");

    const running = await seedTask(db, user.id, "running");
    await db.store.claimNextTask("w", 60_000);
    const flagged = await db.store.requestCancel(running.id);
    expect(flagged).toMatchObject({ status: "running", cancelRequested: true });
    expect(flagged.finishedAt).toBeNull();
    await rejectsWith(db.store.requestCancel("00000000-0000-0000-0000-000000000000"), "not_found");
  });

  it.each(["queued", "completed", "failed"] as const)(
    "honours cancellation before a worker writes %s",
    async (status) => {
      await drainQueue();
      const user = await seedUser(db, `cancel-${status}@example.com`);
      const task = await seedTask(db, user.id);
      await db.store.claimNextTask("w", 60_000);
      await db.store.requestCancel(task.id);
      await rejectsWith(
        db.store.requestInput(task.id, {
          kind: "escalation",
          question: "?",
          options: [],
          details: null,
        }),
        "conflict",
      );
      expect(await db.store.updateTask(task.id, { status })).toMatchObject({
        status: "cancelled",
        cancelRequested: false,
      });
      expect((await db.store.listEvents(task.id, 0, 10)).at(-1)?.type).toBe("task.cancelled");
      expect((await db.store.postMessage(task.id, "resume")).status).toBe("queued");
    },
  );

  it("postMessage requeues a stopped task, and steers one that is working", async () => {
    await drainQueue();
    const user = await seedUser(db, "followup@example.com");
    const task = await seedTask(db, user.id, "followup");

    // Queued or running: stored as guidance for the turn in progress, task untouched.
    const queued = await db.store.postMessage(task.id, "before it starts");
    expect(queued).toMatchObject({ status: "queued" });
    await db.store.claimNextTask("w", 60_000);
    const running = await db.store.postMessage(task.id, "while it runs");
    expect(running).toMatchObject({ status: "running" });
    expect(await db.store.listMessages(task.id, 0)).toMatchObject([
      { text: "before it starts", steer: true },
      { text: "while it runs", steer: true },
    ]);
    const steered = await db.store.listMessages(task.id, 0);
    const lastSteer = steered.at(-1)!.seq;

    await db.store.updateTask(task.id, { status: "failed", error: "boom" });
    const requeued = await db.store.postMessage(task.id, "try again");
    expect(requeued).toMatchObject({
      status: "queued",
      error: null,
      finishedAt: null,
      cancelRequested: false,
      attempts: 0,
    });
    const messages = await db.store.listMessages(task.id, lastSteer);
    expect(messages).toMatchObject([{ text: "try again", steer: false }]);
    expect(await db.store.listMessages(task.id, messages[0]!.seq)).toEqual([]);
    expect((await db.store.listEvents(task.id, 0, 50)).map((e) => e.type).slice(-2)).toEqual([
      "user.message",
      "task.status",
    ]);

    // It is back in the queue for any worker.
    expect((await db.store.claimNextTask("w2", 60_000))?.id).toBe(task.id);

    // Not while it waits for an answer, nor while it is being cancelled.
    await db.store.requestInput(task.id, {
      kind: "repo_confirmation",
      question: "Which repo?",
      options: [],
      details: {},
    });
    await rejectsWith(db.store.postMessage(task.id, "too soon"), "conflict");
    const other = await seedTask(db, user.id, "cancelling");
    await db.store.claimNextTask("w3", 60_000);
    await db.store.requestCancel(other.id);
    await rejectsWith(db.store.postMessage(other.id, "never mind"), "conflict");
    await rejectsWith(
      db.store.postMessage("00000000-0000-0000-0000-000000000000", "nobody"),
      "not_found",
    );
  });

  it("requeueForMessages requeues a finished task only for messages it has not seen", async () => {
    await drainQueue();
    const user = await seedUser(db, "late@example.com");
    const task = await seedTask(db, user.id, "late message");
    await db.store.claimNextTask("w", 60_000);
    await db.store.postMessage(task.id, "one more thing");
    const [message] = await db.store.listMessages(task.id, 0);

    // Still running: the pipeline handles it itself.
    expect(await db.store.requeueForMessages(task.id, 0)).toBe(false);
    await db.store.updateTask(task.id, { status: "completed", phase: "done" });
    // Already taken in by the run.
    expect(await db.store.requeueForMessages(task.id, message!.seq)).toBe(false);
    expect(await db.store.requeueForMessages(task.id, 0)).toBe(true);
    expect(await db.store.getTask(task.id)).toMatchObject({ status: "queued", attempts: 0 });
    // Once queued, a second call changes nothing.
    expect(await db.store.requeueForMessages(task.id, 0)).toBe(false);
    expect((await db.store.claimNextTask("w2", 60_000))?.id).toBe(task.id);
  });

  it("accepts the pr_confirmation input kind", async () => {
    await drainQueue();
    const user = await seedUser(db, "prconfirm@example.com");
    const task = await seedTask(db, user.id, "prconfirm");
    await db.store.claimNextTask("w", 60_000);
    const input = await db.store.requestInput(task.id, {
      kind: "pr_confirmation",
      question: "Which pull request?",
      options: [{ id: "pr-1", label: "#1" }],
      details: null,
    });
    await db.store.answerInput(task.id, input.id, { choice: "pr-1" });
    expect((await db.store.latestAnswer(task.id, "pr_confirmation"))?.answer).toEqual({
      choice: "pr-1",
    });
  });

  it("saves, replaces and loads agent transcripts", async () => {
    const user = await seedUser(db, "transcript@example.com");
    const task = await seedTask(db, user.id);
    expect(await db.store.loadTranscript(task.id, "author")).toBeNull();
    await db.store.saveTranscript(task.id, "author", [{ role: "user", content: [] }]);
    const messages = [
      { role: "user", content: [{ type: "text", text: "binary \u0000 output" }] },
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
    ];
    await db.store.saveTranscript(task.id, "author", messages);
    expect(await db.store.loadTranscript(task.id, "author")).toEqual([
      { role: "user", content: [{ type: "text", text: "binary  output" }] },
      messages[1],
    ]);
    expect(await db.store.loadTranscript(task.id, "reviewer")).toBeNull();
    await rejectsWith(
      db.store.saveTranscript("00000000-0000-0000-0000-000000000000", "author", []),
      "not_found",
    );
  });

  it("scopes tasks to their requester", async () => {
    const a = await seedUser(db, "scope-a@example.com");
    const b = await seedUser(db, "scope-b@example.com");
    const t1 = await seedTask(db, a.id, "a1");
    await seedTask(db, a.id, "a2");
    const t3 = await seedTask(db, b.id, "b1");

    expect((await db.store.getTaskForUser(t1.id, a.id))?.id).toBe(t1.id);
    expect(await db.store.getTaskForUser(t1.id, b.id)).toBeNull();
    const listA = await db.store.listTasksForUser(a.id, { limit: 10 });
    expect(listA.map((t) => t.title)).toEqual(["a2", "a1"]);
    expect((await db.store.listTasksForUser(b.id, { limit: 10 })).map((t) => t.id)).toEqual([
      t3.id,
    ]);

    const page = await db.store.listTasksForUser(a.id, { limit: 10, before: listA[0]!.createdAt });
    expect(page.map((t) => t.title)).toEqual(["a1"]);
    await db.store.requestCancel(t1.id);
    const cancelled = await db.store.listTasksForUser(a.id, { limit: 10, statuses: ["cancelled"] });
    expect(cancelled.map((t) => t.id)).toEqual([t1.id]);
  });

  it("onEvent fires after appendEvent and stops after unsubscribe", async () => {
    const user = await seedUser(db, "notify@example.com");
    const task = await seedTask(db, user.id);
    const seen: { taskId: string; seq: number }[] = [];
    const unsubscribe = await db.store.onEvent((n) => seen.push(n));
    const event = await db.store.appendEvent(task.id, "task.log", { message: "hi" });
    await waitFor(() => seen.some((n) => n.seq === event.seq));
    expect(seen.find((n) => n.seq === event.seq)?.taskId).toBe(task.id);

    await unsubscribe();
    const count = seen.length;
    await db.store.appendEvent(task.id, "task.log", { message: "again" });
    await sleep(150);
    expect(seen).toHaveLength(count);
  });

  it("does not deliver events from a rolled back transaction", async () => {
    const user = await seedUser(db, "rollback@example.com");
    const task = await seedTask(db, user.id);
    let fired = 0;
    const unsubscribe = await db.store.onEvent(() => fired++);
    // The creation event's own notification may still be in flight on the listener socket.
    await sleep(150);
    fired = 0;
    const client = await db.pool.connect();
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO task_events (task_id, type, payload) VALUES ($1, 'task.log', '{}')",
      [task.id],
    );
    await client.query("SELECT pg_notify('af_events', '{}')");
    await client.query("ROLLBACK");
    client.release();
    await sleep(150);
    expect(fired).toBe(0);
    await unsubscribe();
  });

  it("onTaskQueued fires when a task is queued", async () => {
    const user = await seedUser(db, "queued@example.com");
    let fired = 0;
    const unsubscribe = await db.store.onTaskQueued(() => fired++);
    const task = await seedTask(db, user.id);
    await waitFor(() => fired >= 1);
    const before = fired;
    await db.store.claimNextTask("w", 60_000);
    await db.store.updateTask(task.id, { status: "queued" });
    await waitFor(() => fired > before);
    await unsubscribe();
  });

  it("looks users up by token hash and honours revocation", async () => {
    const user = await seedUser(db, "token@example.com");
    await db.store.createApiToken({ userId: user.id, name: "laptop", tokenHash: "hash-1" });
    expect((await db.store.findUserByTokenHash("hash-1"))?.id).toBe(user.id);
    expect(await db.store.findUserByTokenHash("nope")).toBeNull();
    const { rows } = await db.pool.query<{ last_used_at: Date | null }>(
      "SELECT last_used_at FROM api_tokens WHERE token_hash = 'hash-1'",
    );
    expect(rows[0]?.last_used_at).not.toBeNull();

    expect(await db.store.revokeApiTokens(user.id)).toBe(1);
    expect(await db.store.findUserByTokenHash("hash-1")).toBeNull();
    expect(await db.store.revokeApiTokens(user.id)).toBe(0);
    expect((await db.store.findUserByEmail("TOKEN@example.com"))?.id).toBe(user.id);
  });

  it("saves, overwrites and loads checkpoints", async () => {
    const user = await seedUser(db, "ckpt@example.com");
    const task = await seedTask(db, user.id);
    expect(await db.store.loadCheckpoint(task.id)).toBeNull();
    await db.store.saveCheckpoint(task.id, { baseSha: "abc", patch: "diff 1" });
    await db.store.saveCheckpoint(task.id, { baseSha: "def", patch: "" });
    expect(await db.store.loadCheckpoint(task.id)).toEqual({ baseSha: "def", patch: "" });
    await rejectsWith(
      db.store.saveCheckpoint("00000000-0000-0000-0000-000000000000", { baseSha: "x", patch: "" }),
      "not_found",
    );
  });
});

describe.skipIf(!hasTestDatabase)("syncCatalog", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.cleanup();
  });

  const names = (repos: { name: string }[]) => repos.map((r) => r.name);

  it("is idempotent and reports unknown members", async () => {
    const first = await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    expect(first).toMatchObject({ tlas: 2, repos: 3, users: 3 });
    expect(first.warnings).toHaveLength(1);
    expect(first.warnings[0]).toContain("nobody@example.com");
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    for (const table of ["users", "tlas", "repos", "tla_members"]) {
      const { rows } = await db.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      expect(Number(rows[0]!.n)).toBe({ users: 3, tlas: 2, repos: 3, tla_members: 1 }[table]);
    }
    const ada = await db.store.findUserByEmail("ADA@example.com");
    expect(ada).toMatchObject({ displayName: "Ada", scmLogins: { gitlab: "ada" } });
  });

  it("applies visibility rules", async () => {
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    const ada = (await db.store.findUserByEmail("ada@example.com"))!;
    const root = (await db.store.findUserByEmail("root@example.com"))!;
    const eve = (await db.store.findUserByEmail("eve@example.com"))!;

    expect(names(await db.store.listReposForUser(ada.id))).toEqual(["site", "api", "ledger"]);
    const adaCatalog = await db.store.listCatalogForUser(ada.id);
    expect(adaCatalog.map((t) => t.key)).toEqual(["OPN", "PAY"]);
    expect(names(adaCatalog.find((t) => t.key === "PAY")!.repos)).toEqual(["api", "ledger"]);
    expect(adaCatalog[0]?.repos[0]).toMatchObject({
      tlaKey: "OPN",
      name: "site",
      scmProvider: "gitlab",
    });
    expect(adaCatalog[0]?.settings).toMatchObject({
      submission: "any-user",
      scmProvider: "gitlab",
    });

    expect((await db.store.listCatalogForUser(eve.id)).map((t) => t.key)).toEqual(["OPN"]);
    expect((await db.store.listCatalogForUser(root.id)).map((t) => t.key)).toEqual(["OPN", "PAY"]);
    expect(await db.store.listCatalogForUser("00000000-0000-0000-0000-000000000000")).toEqual([]);

    const ledger = (await db.store.listReposForUser(ada.id)).find((r) => r.name === "ledger")!;
    expect(ledger).toMatchObject({ aliases: ["l"], setup: ["pnpm i"], readOnly: false });
    expect(ledger.verify).toBeUndefined();
    expect((await db.store.getRepo(ledger.id))?.tlaKey).toBe("PAY");
  });

  it("replaces membership and deactivates what left the config", async () => {
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    const ada = (await db.store.findUserByEmail("ada@example.com"))!;
    const eve = (await db.store.findUserByEmail("eve@example.com"))!;
    const base = config();
    const pay = base.tlas[0]!;
    const smaller: FactoryConfig = {
      ...base,
      tlas: [{ ...pay, members: ["eve@example.com"], repos: [pay.repos[0]!] }],
    };
    await syncCatalog(db.pool, smaller, { scmProvider: "gitlab" });

    expect((await db.store.listCatalogForUser(ada.id)).map((t) => t.key)).toEqual([]);
    const eveCatalog = await db.store.listCatalogForUser(eve.id);
    expect(eveCatalog.map((t) => t.key)).toEqual(["PAY"]);
    expect(names(eveCatalog[0]!.repos)).toEqual(["ledger"]);

    const { rows } = await db.pool.query<{ key: string; active: boolean }>(
      "SELECT key, active FROM tlas ORDER BY key",
    );
    expect(rows).toEqual([
      { key: "OPN", active: false },
      { key: "PAY", active: true },
    ]);
    const repoCount = await db.pool.query<{ n: string }>("SELECT count(*) AS n FROM repos");
    expect(Number(repoCount.rows[0]!.n)).toBe(3);

    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    expect((await db.store.listCatalogForUser(ada.id)).map((t) => t.key)).toEqual(["OPN", "PAY"]);
    expect(names((await db.store.listCatalogForUser(ada.id))[1]!.repos)).toEqual(["api", "ledger"]);
  });
});

describe.skipIf(!hasTestDatabase)("conversation leases", () => {
  it("upgrades existing rows and separates box slots from service leases in both directions", async () => {
    const db = await createTestDatabase();
    try {
      const { pool, store } = db;
      await pool.query(`ALTER TABLE tasks DROP CONSTRAINT conversation_lease;
        DROP INDEX conversation_message_request;
        DELETE FROM schema_migrations WHERE version='0022_conversations'`);
      const user = await seedUser(db, "chat@example.com");
      const box = await seedTask(db, user.id);
      expect(await migrate(pool)).toEqual(["0022_conversations"]);
      const create = () =>
        store.createTask({
          requesterId: user.id,
          title: "Test",
          prompt: "Hello",
          state: initialState(),
          options: { workflow: "conversation" },
        });
      const chat = await create();
      const second = await create();
      const owners = ["conversation:one", "conversation:two"];
      const claims = await Promise.all(owners.map((id) => store.claimConversation(id, 60000, 1)));
      expect(claims.filter(Boolean)).toHaveLength(1);
      const worker = owners[claims.findIndex(Boolean)]!;
      expect(claims.find(Boolean)?.id).toBe(chat.id);
      const revision = { provider: "git", ref: "main", sha: "a".repeat(40) } as const;
      expect(await store.writeConversation(chat.id, worker, { kind: "revision", revision })).toBe(
        true,
      );
      expect(await store.queueSnapshot(5)).toMatchObject({ running: 0, queued: [{ id: box.id }] });
      expect((await store.claimNextTask("box", 60000))?.id).toBe(box.id);
      expect(await store.claimNextTask("box-2", 60000)).toBeNull();
      await store.requestCancel(second.id);
      await pool.query(
        "UPDATE tasks SET lease_expires_at = now()-interval '1 second' WHERE id=$1",
        [chat.id],
      );
      expect(await store.heartbeat(chat.id, worker, 60000)).toMatchObject({ owned: false });
      expect(await store.recoverConversations(3)).toBe(1);
      const fresh = "conversation:fresh";
      expect(await store.claimConversation(fresh, 60000, 1)).toMatchObject({
        id: chat.id,
        state: { baseBranch: "main", baseSha: revision.sha },
      });
      expect(
        await store.writeConversation(chat.id, fresh, {
          kind: "revision",
          revision: { ...revision, sha: "b".repeat(40) },
        }),
      ).toBe(false);
      expect(
        await store.writeConversation(chat.id, worker, {
          kind: "activity",
          activity: { tool: "read_file", summary: "late", phase: "started", toolCallId: "read-1" },
        }),
      ).toBe(false);
      const delta = { kind: "delta", text: "late" } as const;
      expect(await store.writeConversation(chat.id, worker, delta)).toBe(false);
      const checklist = { steps: ["Read the code", "Answer"], done: 1 };
      const listed = { kind: "checklist", checklist } as const;
      expect(await store.writeConversation(chat.id, worker, listed)).toBe(false);
      expect((await store.getTask(chat.id))?.state).not.toHaveProperty("checklist");
      expect(await store.writeConversation(chat.id, fresh, listed)).toBe(true);
      // The run that takes over goes on from it. Clients replay it as an event.
      expect(await store.getTask(chat.id)).toMatchObject({
        state: { checklist: { ...checklist, turn: 1 } },
      });
      expect((await store.listEvents(chat.id, 0, 100)).at(-1)).toMatchObject({
        type: "agent.checklist",
        payload: { role: "author", ...checklist },
      });
      expect(await store.writeConversation(chat.id, fresh, { kind: "shutdown" })).toBe(true);
      expect((await store.claimConversation(worker, 60000, 1))?.id).toBe(chat.id);
      await store.postMessage(chat.id, "later", "later-key", undefined, undefined, true);
      await store.postMessage(chat.id, "one more thing", "key");
      await store.postMessage(chat.id, "also later", "second-key", undefined, undefined, true);
      expect(await store.listMessages(chat.id, 0)).toMatchObject([
        { text: "one more thing", steer: true },
      ]);
      await store.writeConversation(chat.id, worker, {
        kind: "complete",
        through: 0,
        text: "first",
        messages: [],
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      });
      expect(await store.getTask(chat.id)).toMatchObject({
        status: "queued",
        state: { turn: 2, baseSha: null, baseBranch: null },
      });
      expect(await store.listMessages(chat.id, 0)).toMatchObject([
        { text: "one more thing", steer: true },
        { text: "later\n\nalso later", steer: false },
      ]);
      expect((await store.claimConversation(fresh, 60000, 1))?.id).toBe(chat.id);
      await store.requestCancel(chat.id);
      expect(await store.writeConversation(chat.id, fresh, delta)).toBe(false);
      expect(await store.getTask(chat.id)).toMatchObject({ status: "cancelled" });
      expect(
        (await store.listEvents(chat.id, 0, 100)).filter((e) => e.type === "agent.message"),
      ).toEqual([]);
    } finally {
      await db.cleanup();
    }
  });
});
