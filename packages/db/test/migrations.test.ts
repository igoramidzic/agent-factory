import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initialState } from "@af/core";
import { describe, expect, it } from "vitest";
import { defaultMigrationsDir, migrate } from "../src/index";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "../src/testing";
import { seedTask, seedUser, waitFor } from "./helpers";

/** Runs on a database of its own, because each of these changes the schema. */
const upgrade = (name: string, run: (existing: TestDatabase) => Promise<void>) =>
  it(name, async () => {
    const existing = await createTestDatabase();
    try {
      await run(existing);
    } finally {
      await existing.cleanup();
    }
  });

// Databases remember each of these by name, so an applied one is never renamed.
const versions = [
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
  "0054_close_old_tasks",
  "0055_drop_unused",
  "0056_drop_mcp_tokens",
  "0057_chat_feedback",
  "0058_draft_per_repository",
];

describe.skipIf(!hasTestDatabase)("migrations", () => {
  upgrade(
    "apply once and in order, also when several processes start together",
    async ({ pool }) => {
      expect((await readdir(defaultMigrationsDir)).sort()).toEqual(versions.map((v) => v + ".sql"));
      expect(await migrate(pool)).toEqual([]);
      await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      const results = await Promise.all([migrate(pool), migrate(pool), migrate(pool)]);
      expect(results.flat()).toEqual(versions);
    },
  );

  upgrade("upgrades existing chats and deletes sent previews with their chat", async (existing) => {
    const { store, pool } = existing;
    const user = await seedUser(existing, "attachments@example.com");
    const task = await store.createTask({
      requesterId: user.id,
      prompt: "Hello",
      title: "Hello",
      options: { workflow: "conversation" },
      state: { ...initialState(), intent: "ask" },
    });
    await existing.setTask(task.id, { status: "completed" });
    const history = await store.listEvents(task.id, 0, 100);
    await pool.query(
      "DROP TABLE chat_files; DELETE FROM schema_migrations WHERE version='0041_chat_files'",
    );
    expect(await migrate(pool)).toEqual(["0041_chat_files"]);
    expect(await store.listEvents(task.id, 0, 100)).toEqual(history);
    expect(await store.messageFiles(task.id, history[0]!.seq)).toBeNull();
    const files = [{ kind: "text" as const, name: "sample.txt", text: "Example" }];
    await store.postMessage(task.id, "Read", {
      requestId: "sample",
      turn: { intent: "ask", attachment: { kind: "files", files } },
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
    await existing.setTask(task.id, { status: "completed" });
    await store.deleteTask(task.id);
    expect((await pool.query("SELECT 1 FROM chat_files")).rows).toEqual([]);
  });

  upgrade("upgrades existing tasks with separate, cascading side history", async (existing) => {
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
    await expect(store.sideChats.append(task.id, input, reply)).rejects.toMatchObject({
      code: "conflict",
    });
    await pool.query("DELETE FROM tasks WHERE id=$1", [task.id]);
    expect(await store.sideChats.turns(task.id, input.chatId)).toEqual([]);
  });

  upgrade("preserves existing tasks when upgrading to workspace environments", async (existing) => {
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
  });

  upgrade(
    "preserves existing environment settings through the dependency policy upgrade",
    async (existing) => {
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
    },
  );

  upgrade(
    "turns environments and chat folders into projects without losing a chat",
    async (existing) => {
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
    },
  );

  upgrade("keeps existing tasks listed when upgrading to archiving", async (existing) => {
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
  });

  upgrade(
    "preserves existing chats on upgrade and new chats when their project is deleted",
    async (existing) => {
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
    },
  );

  upgrade("can upgrade a database that already has the provider index", async (existing) => {
    await existing.pool.query(
      "DELETE FROM schema_migrations WHERE version='0021_provider_workspaces'",
    );
    expect(await migrate(existing.pool)).toEqual(["0021_provider_workspaces"]);
  });

  upgrade(
    "upgrades an existing GitLab workspace and keeps each provider independent",
    async (existing) => {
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
    },
  );

  upgrade(
    "preserves queued tasks and their queue time when upgrading from 0019",
    async (existing) => {
      const { pool, store } = existing;
      await pool.query(`DROP FUNCTION set_queued_at() CASCADE;
      ALTER TABLE tasks DROP COLUMN queued_at;
      DELETE FROM schema_migrations WHERE version IN ('0020_runner_starts','0055_drop_unused')`);
      const user = await seedUser(existing, "before-starts@example.com");
      const task = await seedTask(existing, user.id);
      expect(await migrate(pool)).toEqual(["0020_runner_starts", "0055_drop_unused"]);
      await store.renameTask(task.id, "A new title");
      const queued = () =>
        pool.query<{ queued_at: Date }>("SELECT queued_at FROM tasks WHERE id=$1", [task.id]);
      expect((await queued()).rows).toEqual([{ queued_at: task.updatedAt }]);
      // Back in the queue, it carries a new time.
      await store.requestCancel(task.id);
      await store.postMessage(task.id, "Again");
      expect((await queued()).rows[0]!.queued_at.getTime()).toBeGreaterThan(
        task.updatedAt.getTime(),
      );
    },
  );

  upgrade(
    "backfills Jira people and one assigned issue when upgrading from 0017",
    async (existing) => {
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
    },
  );

  upgrade("keeps existing sign-ins and tasks when upgrading from 0016", async (existing) => {
    const { pool, store } = existing;
    await pool.query(`DROP TABLE task_submissions;
      DELETE FROM schema_migrations
        WHERE version IN ('0017_agent_intake','0056_drop_mcp_tokens')`);
    const user = await seedUser(existing, "intake@example.com");
    await store.createApiToken({ userId: user.id, name: "existing", tokenHash: "before" });
    const task = await seedTask(existing, user.id);
    expect(await migrate(pool)).toEqual(["0017_agent_intake", "0056_drop_mcp_tokens"]);
    expect(await store.getTask(task.id)).toEqual(task);
    expect(await store.findUserByTokenHash("before")).toMatchObject({ id: user.id });
  });

  upgrade(
    "removes the obsolete completion flag without losing existing accounts",
    async (existing) => {
      await existing.pool
        .query(`ALTER TABLE users ADD COLUMN onboarding_completed boolean NOT NULL DEFAULT true;
      DELETE FROM schema_migrations WHERE version='0034_remove_onboarding'`);
      const user = await seedUser(existing, "existing@example.com");
      expect(await migrate(existing.pool)).toEqual(["0034_remove_onboarding"]);
      expect(await existing.store.getUser(user.id)).toEqual(user);
      const result = await existing.pool.query("SELECT * FROM users WHERE id = $1", [user.id]);
      expect(result.rows[0]).not.toHaveProperty("onboarding_completed");
    },
  );

  upgrade(
    "upgrades existing tasks from 0011 and reads only the latest activity of a turn",
    async (existing) => {
      await existing.pool.query(`DROP FUNCTION notify_task_update() CASCADE;
      DROP INDEX task_activity_idx,tasks_recent_idx,tasks_active_idx;
      DELETE FROM schema_migrations WHERE version='0012_task_updates'`);
      const user = await seedUser(existing, "upgrade12@example.com");
      const task = await seedTask(existing, user.id);
      const add = existing.addEvent.bind(existing, task.id);
      await add("agent.tool", { tool: "read" });
      await add("agent.tool", { tool: "test" });
      await add("agent.tool", { phase: "finished", outputTail: "ignored" });
      await add("task.log", { message: "ignored" });
      expect(await migrate(existing.pool)).toEqual(["0012_task_updates"]);
      const activity = async () =>
        (await existing.store.listTaskActivity([task.id])).map((e) => e.payload);
      expect(await activity()).toEqual([{ tool: "test" }]);
      await add("task.completed");
      expect(await activity()).toEqual([]);
      const seen: string[] = [];
      const off = await existing.store.onTaskChange((n) => {
        if (n && "id" in n) seen.push(n.id);
      });
      await existing.pool.query("BEGIN; UPDATE tasks SET updated_at=now(); ROLLBACK");
      await existing.store.deleteTask(task.id);
      await waitFor(() => seen.length > 0);
      await off();
      expect(seen).toEqual([task.id]);
    },
  );

  upgrade(
    "moves what a push once said for the agent into the answer before it",
    async (existing) => {
      const { store, pool } = existing;
      const owner = await seedUser(existing, "upgrade-push@example.com");
      const task = await seedTask(existing, owner.id);
      const offer = { label: "Send now", message: "Send the reply." };
      const push = { id: "p", phase: "published" };
      const said = "Fixed.\n\nOnce this is pushed, I’ll show you a reply to sam’s comment.";
      await existing.addEvent(task.id, "task.completed", { turn: 1, summary: "First." });
      await existing.addEvent(task.id, "task.completed", { turn: 2, summary: said });
      await existing.addEvent(task.id, "publication", { ...push, phase: "pushing" });
      await existing.addEvent(task.id, "publication", {
        ...push,
        proposal: { text: "I’d reply:\n\n> Renamed.", offer },
      });
      await existing.addEvent(task.id, "task.completed", { turn: 3, summary: "Later." });
      await pool.query("ALTER TABLE plugin_actions ADD COLUMN awaits uuid");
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
    },
  );

  upgrade(
    "ends tasks that nothing works on any more when upgrading from 0052",
    async (existing) => {
      const { store, pool } = existing;
      const user = await seedUser(existing, "before-chats@example.com");
      const chat = await seedTask(existing, user.id, "chat");
      const old: Record<string, string> = {};
      for (const status of ["queued", "running", "awaiting_input", "completed"]) {
        const { id } = await seedTask(existing, user.id, status);
        await pool.query("UPDATE tasks SET options='{}', status=$2 WHERE id=$1", [id, status]);
        old[status] = id;
      }
      await pool.query("DELETE FROM schema_migrations WHERE version='0054_close_old_tasks'");
      expect(await migrate(pool)).toEqual(["0054_close_old_tasks"]);
      const { completed, ...open } = old;
      for (const id of Object.values(open)) {
        expect(await store.getTask(id)).toMatchObject({
          status: "cancelled",
          finishedAt: expect.any(Date) as Date,
        });
        expect((await store.listEvents(id, 0, 10)).at(-1)).toMatchObject({
          type: "task.cancelled",
          payload: { reason: expect.stringContaining("Start a new chat") as string },
        });
      }
      expect((await store.getTask(completed!))?.status).toBe("completed");
      expect(await store.listEvents(completed!, 0, 10)).toHaveLength(1);
      expect(await store.getTask(chat.id)).toEqual(chat);
    },
  );

  upgrade(
    "drops what nothing uses any more, and no chat with it, when upgrading from 0054",
    async (existing) => {
      const { store, pool } = existing;
      const before = await mkdtemp(join(tmpdir(), "af-migrations-"));
      try {
        await cp(defaultMigrationsDir, before, { recursive: true });
        await rm(join(before, "0055_drop_unused.sql"));
        await rm(join(before, "0056_drop_mcp_tokens.sql"));
        await rm(join(before, "0057_chat_feedback.sql"));
        await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
        await migrate(pool, before);
      } finally {
        await rm(before, { recursive: true });
      }
      const user = await seedUser(existing, "before-drop@example.com");
      const waiting = await seedTask(existing, user.id, "waiting");
      const done = await seedTask(existing, user.id, "done");
      await existing.setTask(done.id, { status: "completed" });
      const runner = `INSERT INTO runners (id, task_id) VALUES ('old', '${done.id}')`;
      await pool.query(`UPDATE tasks SET warm_worker='old', dispatch_id=gen_random_uuid();
        INSERT INTO input_requests (task_id, kind, question)
          VALUES ('${done.id}', 'clarification', 'Which part?'); ${runner}`);
      const chats = async () =>
        Promise.all(
          [waiting, done].map(async ({ id }) => [
            await store.getTask(id),
            await store.listEvents(id, 0, 10),
          ]),
        );
      const kept = await chats();
      const queue = "SELECT id, queued_at FROM tasks ORDER BY id";
      const { rows: queued } = await pool.query(queue);

      expect(await migrate(pool)).toEqual([
        "0055_drop_unused",
        "0056_drop_mcp_tokens",
        "0057_chat_feedback",
      ]);
      expect(await chats()).toEqual(kept);
      expect((await pool.query(queue)).rows).toEqual(queued);
      await expect(pool.query(runner)).rejects.toMatchObject({ code: "42P01" });
      // Chats join the queue and leave it as before.
      const { rows } = await pool.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_name='tasks'",
      );
      expect(rows.filter(({ column_name: name }) => /^(warm|dispatch)_/.test(name))).toEqual([]);
      const claimed = await store.claimConversation("conversation:new", 60_000, 1);
      expect(claimed?.id).toBe(waiting.id);
      await store.postMessage(done.id, "Again");
      expect((await pool.query(queue)).rows).toEqual(
        expect.arrayContaining([
          { id: waiting.id, queued_at: null },
          { id: done.id, queued_at: expect.any(Date) as Date },
        ]),
      );
    },
  );

  upgrade(
    "removes only the tokens of connected agents when upgrading from 0055",
    async (existing) => {
      const { pool, store } = existing;
      await pool.query(`ALTER TABLE api_tokens ADD COLUMN mcp_expires_at timestamptz;
      DELETE FROM schema_migrations WHERE version='0056_drop_mcp_tokens'`);
      const user = await seedUser(existing, "tokens@example.com");
      for (const tokenHash of ["kept", "agent"])
        await store.createApiToken({ userId: user.id, name: tokenHash, tokenHash });
      await pool.query(
        "UPDATE api_tokens SET mcp_expires_at=now()+interval '1 day' WHERE token_hash='agent'",
      );
      expect(await migrate(pool)).toEqual(["0056_drop_mcp_tokens"]);
      expect(await store.findUserByTokenHash("kept")).toEqual(user);
      expect(await store.findUserByTokenHash("agent")).toBeNull();
      // A grant still needs a GitLab login.
      await expect(
        pool.query("UPDATE api_tokens SET analyst_grant='sealed', analyst_expires_at=now()"),
      ).rejects.toMatchObject({ code: "23514" });
    },
  );
});
