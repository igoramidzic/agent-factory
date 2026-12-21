import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { content, loadEnv, parseState, type RepositoryRevision } from "@af/core";
import { createGitFixture, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase } from "@af/db/testing";

export async function publicationFixture(
  provider: RepositoryRevision["provider"] = "git",
  offline = false,
  files: Record<string, string> = {},
) {
  const dir = offline && process.env.AF_TEST_PNPM_FIXTURE;
  const git = await createGitFixture({
    ...files,
    ...(dir && {
      "package.json": await readFile(join(dir, "package.json"), "utf8"),
      "pnpm-lock.yaml": await readFile(join(dir, "pnpm-lock.yaml"), "utf8"),
      "focused.test.js": 'import {it,expect} from "vitest"; it("adds",()=>expect(1+1).toBe(2));',
    }),
    "script.sh": "one\n",
    old: "remove\n",
    unchanged: "keep",
    "example.test.cjs": `const assert=require("node:assert"),fs=require("node:fs");
  require("node:test")("script exists",()=>{assert.ok(fs.existsSync("script.sh"));assert.ok(!process.env.GITLAB_TOKEN);assert.ok(!process.env.GH_TOKEN);});`,
  });
  const path = join(git.path, "remote.git");
  const run = (...args: string[]) => execFileSync("git", args, { cwd: git.path, encoding: "utf8" });
  run("update-index", "--chmod=+x", "script.sh");
  run("commit", "-qm", "make executable");
  run("clone", "--quiet", "--bare", ".", path);
  const remote = (...args: string[]) => run("--git-dir", path, ...args);
  const sha = remote("rev-parse", "main").trim();
  const db = await createTestDatabase();
  const { store, pool } = db;
  await syncCatalog(
    pool,
    {
      version: 1,
      defaults: { scmProvider: provider },
      users: ["one", "two"].map((name) => ({
        name,
        email: name + "@example.com",
        admin: false,
        scm: {},
      })),
      tlas: [
        {
          key: "DEV",
          name: "dev",
          description: "",
          members: ["one@example.com", "two@example.com"],
          submission: "members",
          repos: [
            {
              name: "demo",
              slug: path,
              description: "",
              aliases: [],
              setup: dir ? ["pnpm install --frozen-lockfile --ignore-scripts"] : [],
              verify: dir
                ? ["pnpm exec vitest run focused.test.js"]
                : ["node --test example.test.cjs"],
              readOnly: false,
            },
          ],
        },
      ],
    },
    { scmProvider: provider },
  );
  const owner = (await store.findUserByEmail("one@example.com"))!;
  const repo = (await store.listReposForUser(owner.id))[0]!;
  const env = loadEnv({
    AF_PROFILE: "local",
    AF_DB_SCHEMA: "p" + randomUUID().replaceAll("-", ""),
    AF_DATA_DIR: join(git.path, "scratch"),
    AF_SANDBOX_IMAGE: dir
      ? process.env.AF_TEST_PNPM_IMAGE + ":ready"
      : (process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm"),
    AF_SANDBOX_RUNTIME: process.env.AF_TEST_SANDBOX_RUNTIME ?? "podman",
    AF_CONVERSATION_EDITS: "true",
    AF_CONVERSATION_EXECUTION: "true",
    AF_CONVERSATION_PUBLICATION: "true",
    AF_SCM_GIT_PUSH_OPTIONS: "merge_request.create",
    AF_SCM_GIT_AUTHOR_NAME: "Fixture",
    AF_SCM_GIT_AUTHOR_EMAIL: "fixture@example.com",
  });
  const save = async (id: string, follow = false) => {
    const state = parseState((await store.getTask(id))!.state);
    const base = { provider, ref: state.baseBranch!, sha: state.baseSha! };
    const draft = content(
      base,
      randomUUID(),
      follow
        ? [{ path: "note", before: "hello\r\n", after: "next", mode: "100644" }]
        : [
            { path: "script.sh", before: "one\n", after: "two\n", mode: "100755" },
            { path: "old", before: "remove\n", after: null, mode: "100644" },
            { path: "note", before: null, after: "hello\r\n", mode: "100644" },
          ],
    );
    await pool.query(
      `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,turn,action,digest,files,completed_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'edit',$8,$9,now())`,
      [
        draft.id,
        id,
        owner.id,
        repo.id,
        path,
        base,
        state.turn,
        draft.digest,
        JSON.stringify(draft.files),
      ],
    );
    await store.appendEvent(id, "draft", {
      phase: "saved",
      turn: state.turn,
      messageId: "answer-1",
      revision: draft.id,
    });
    return draft;
  };
  const chat = async () => {
    const { id } = await store.createTask({
      requesterId: owner.id,
      repo,
      title: "Update a script",
      prompt: "Private rationale, publish this",
      options: { workflow: "conversation" },
    });
    const runner = "conversation:" + randomUUID();
    await store.claimConversation(runner, 30000, 1);
    await store.writeConversation(id, runner, {
      kind: "revision",
      revision: { provider, ref: "main", sha },
      pin: true,
      slug: path,
    });
    const draft = await save(id);
    await store.writeConversation(id, runner, {
      kind: "complete",
      through: 0,
      messages: [],
      text: "I saved the script changes privately.",
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    });
    return { id, draft };
  };
  const models = new ScriptedModel(() => [
    [
      {
        tool: "submit_review",
        input: { verdict: "approve", summary: "Looks good.", findings: [], prior_findings: [] },
      },
    ],
  ]);
  return {
    store,
    pool,
    owner,
    repo,
    remote,
    env,
    models,
    chat,
    save,
    sha,
    path,
    async cleanup() {
      await db.cleanup();
      await git.cleanup();
    },
  };
}
