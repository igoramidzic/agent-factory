import { randomUUID } from "node:crypto";
import type { RepositoryChoice } from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { createPool, readChoice, saveChoice, transaction } from "@af/db/connection";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { startService } from "../src/service";
import { loadSettings } from "../src/settings";
import { simulatedGitLab } from "./simulated-gitlab";

/** The service beside the chats, in the database that has their tables. */
async function setup(settings: Record<string, string> = {}) {
  const chats = await createTestDatabase();
  onTestFinished(() => chats.cleanup());
  const start = async (changes: Record<string, string> = {}, options = {}) => {
    const service = await startService(
      loadSettings({
        DATABASE_URL: chats.databaseUrl,
        LOG_LEVEL: "silent",
        PORT: "0",
        ...settings,
        ...changes,
      }),
      { model: new ScriptedModel(() => []).languageModel("reviewer"), ...options },
    );
    onTestFinished(() => service.stop());
    return service;
  };
  const tables = async (schema: string) =>
    (
      await chats.pool.query<{ name: string }>(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=$1 ORDER BY 1",
        [schema],
      )
    ).rows.map(({ name }) => name);
  const applied = async (schema: string) =>
    (
      await chats.pool.query<{ version: string }>(
        `SELECT version FROM ${schema}.schema_migrations ORDER BY 1`,
      )
    ).rows.map(({ version }) => version);
  return { chats, start, tables, applied };
}

describe.skipIf(!hasTestDatabase)("the service", () => {
  it("keeps to a schema of its own in the database of the chats", async () => {
    const gitlab = await simulatedGitLab(
      { "a.ts": "a\n" },
      {
        "token-bot": { id: 9, username: "review-bot", level: 30 },
      },
    );
    onTestFinished(() => gitlab.close());
    gitlab.push("change", { "a.ts": "b\n" });
    // It changes while the service is up.
    gitlab.open(7, "change", { updated: new Date(Date.now() + 60_000) });
    const { chats, start, tables, applied } = await setup({
      AF_SCM_GITLAB_URL: gitlab.url,
      AF_AUTO_REVIEW_GITLAB: "acme",
      AF_AUTO_REVIEW_GITLAB_TOKEN: "token-bot",
    });
    const before = [await tables("public"), await applied("public")];
    const service = await start();
    expect(await (await fetch(service.address + "/health")).json()).toEqual({ ok: true });
    expect(await tables("auto_review")).toEqual([
      "choice",
      "evaluations",
      "findings",
      "instructions",
      "reports",
      "reviews",
      "runs",
      "schema_migrations",
      "scopes",
      "settings",
      "targets",
      "trial_findings",
      "trials",
    ]);
    await vi.waitFor(async () => {
      const { rows } = await chats.pool.query("SELECT project,status FROM auto_review.reviews");
      expect(rows).toEqual([{ project: "acme/shop", status: "queued" }]);
    });
    await service.stop();
    await expect(fetch(service.address + "/health")).rejects.toThrow();

    // The next start finds its tables as they are. Under another name there are none yet.
    await start();
    await start({ AF_AUTO_REVIEW_DB_SCHEMA: "second" });
    expect(await applied("auto_review")).toEqual(await applied("second"));
    expect([await tables("public"), await applied("public")]).toEqual(before);
  });

  it("lets those read its tables that the settings name, and nothing more", async () => {
    const { chats, start } = await setup();
    const reader = `af-reader-${randomUUID()}`;
    await chats.pool.query(`CREATE ROLE "${reader}"`);
    onTestFinished(async () => {
      await chats.pool.query(`DROP OWNED BY "${reader}"`);
      await chats.pool.query(`DROP ROLE "${reader}"`);
    });
    // Each start does it, also when it was done before.
    for (let count = 0; count < 2; count++)
      await (await start({ AF_AUTO_REVIEW_READERS: reader })).stop();
    const as = (sql: string) =>
      transaction(chats.pool, async (db) => {
        await db.query(`SET LOCAL ROLE "${reader}"`);
        return (await db.query<{ id: string }>(sql)).rows;
      });
    expect(await as("SELECT id FROM auto_review.reviews")).toEqual([]);
    const adding =
      "INSERT INTO auto_review.evaluations(name,kind,model) VALUES('E','judges','x:judge') RETURNING id";
    for (const sql of ["DELETE FROM auto_review.reviews", adding])
      await expect(as(sql)).rejects.toThrow("permission denied");
    // Whoever turns on evaluations lets them start some. The reviews stay as they are.
    await (await start({ AF_AUTO_REVIEW_READERS: reader, AF_AUTO_REVIEW_EVALUATIONS: "1" })).stop();
    expect(await as(adding)).toHaveLength(1);
    await expect(as("DELETE FROM auto_review.reviews")).rejects.toThrow("permission denied");
    // A report can be added, and then it stays.
    const report = "INSERT INTO auto_review.reports(evaluations,format,content)";
    await as(`${report} VALUES(ARRAY[gen_random_uuid()],1,'{}')`);
    for (const more of [
      "UPDATE auto_review.reports SET name='Other'",
      "DELETE FROM auto_review.reports",
    ])
      await expect(as(more)).rejects.toThrow("permission denied");
    // They pick what is reviewed, and do not touch what the settings name.
    await as("UPDATE auto_review.choice SET chosen=NULL,chosen_by='Ada',chosen_at=now()");
    for (const more of [
      "UPDATE auto_review.choice SET settings=NULL",
      "DELETE FROM auto_review.choice",
    ])
      await expect(as(more)).rejects.toThrow("permission denied");
  });

  it("starts to review once somebody picks something, and goes by that from then on", async () => {
    const gitlab = await simulatedGitLab(
      { "a.ts": "a\n" },
      { "token-bot": { id: 9, username: "review-bot", level: 30 } },
    );
    onTestFinished(() => gitlab.close());
    gitlab.push("change", { "a.ts": "b\n" });
    gitlab.open(7, "change", { updated: new Date(Date.now() + 60_000) });
    const { chats, start } = await setup({
      AF_SCM_GITLAB_URL: gitlab.url,
      AF_AUTO_REVIEW_GITLAB_TOKEN: "token-bot",
    });
    await start({}, { choiceMs: 20 });
    const pool = createPool(chats.databaseUrl, { schema: "auto_review" });
    onTestFinished(() => pool.end());
    const none = { names: [], except: [] };
    expect(await readChoice(pool)).toEqual({
      settings: { gitlab: none, github: none },
      chosen: null,
      by: null,
      at: null,
    });
    const pick = async (chosen: RepositoryChoice | null) =>
      saveChoice(pool, { chosen, by: "Ada", seen: (await readChoice(pool)).at });
    const watched = async () =>
      (
        await pool.query<{ name: string }>(
          "SELECT name FROM scopes WHERE dropped_at IS NULL ORDER BY name",
        )
      ).rows.map(({ name }) => name);
    expect(await pick({ gitlab: { names: ["acme"], except: [] }, github: none })).toBe(true);
    await vi.waitFor(async () => {
      const { rows } = await pool.query("SELECT project,status FROM reviews");
      expect(rows).toEqual([{ project: "acme/shop", status: "queued" }]);
    });
    expect(await watched()).toEqual(["acme"]);
    // Back to the settings, which name nothing.
    await pick(null);
    await vi.waitFor(async () => expect(await watched()).toEqual([]));
    // Whoever saves has to have seen the latest choice.
    expect(await saveChoice(pool, { chosen: null, by: "Eve", seen: null })).toBe(false);
  });

  it("runs evaluations when it is told to, and says so", async () => {
    const { chats, start } = await setup({ AF_AUTO_REVIEW_MODEL: "x:reviewer" });
    const said = async () =>
      (
        await chats.pool.query<{ evaluations: number }>(
          "SELECT model,effort,evaluations FROM auto_review.settings",
        )
      ).rows;
    const off = await start();
    expect(await said()).toEqual([{ model: "x:reviewer", effort: "medium", evaluations: 0 }]);
    await chats.pool.query(
      `WITH e AS (INSERT INTO auto_review.evaluations(name,kind,model,judge)
         VALUES('E','reviews','x:one','x:judge') RETURNING id)
       INSERT INTO auto_review.trials(evaluation_id,position,model,case_id,repeat)
       SELECT id,0,'x:one','nowhere/gone',1 FROM e`,
    );
    const status = async () =>
      (await chats.pool.query<{ status: string }>("SELECT status FROM auto_review.trials")).rows[0]!
        .status;
    await off.stop();
    expect(await status()).toBe("queued");
    await start({ AF_AUTO_REVIEW_EVALUATIONS: "2" });
    expect(await said()).toMatchObject([{ evaluations: 2 }]);
    await vi.waitFor(async () => expect(await status()).toBe("failed"));
  });

  it("is up with nothing to review, and does not start when it could review nothing", async () => {
    const { chats, start } = await setup();
    const connections = async () =>
      (
        await chats.pool.query<{ open: number }>(
          "SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname=current_database()",
        )
      ).rows[0]!.open;
    const before = await connections();
    const idle = await start({}, { model: undefined });
    expect((await fetch(idle.address + "/health")).status).toBe(200);
    await idle.stop();

    const named = { AF_AUTO_REVIEW_GITLAB: "acme", AF_AUTO_REVIEW_GITLAB_TOKEN: "token-bot" };
    await expect(
      start({ ...named, AF_AUTO_REVIEW_MODEL: "anthropic:claude" }, { model: undefined }),
    ).rejects.toThrow("ANTHROPIC_API_KEY");
    // It left no connection behind.
    await vi.waitFor(async () => expect(await connections()).toBeLessThanOrEqual(before));
  });
});
