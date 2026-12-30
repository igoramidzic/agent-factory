import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANALYSIS_VERSION, IndexStore } from "@af/codebase-index";
import { content, fill } from "@af/codebase-index/testing";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { Job, type JobPlan, type JobView } from "../src/server/job";
import { secretsOf } from "../src/server/process";
import type { IndexRun, IndexState, Listed } from "@af/admin-api";
import { databaseWith, insert } from "@af/admin-api/testing";
import { loadSettings } from "../src/server/settings";
import { adminOn, emptyFolder } from "./server";

const TOKEN = "glpat-very-secret";
const acme = { AF_CODEBASE_INDEX_GITLAB: "acme", AF_CODEBASE_INDEX_GITLAB_TOKEN: TOKEN };

/** Writes lines as the job does, and goes on until it is asked to stop. */
const line = (severity: string, message: string, fields = {}) =>
  `console.log(${JSON.stringify(JSON.stringify({ severity, message, ...fields }))});`;
const UNTIL_STOPPED = `const wait = setInterval(() => {}, 1000);
  process.once("SIGTERM", () => { clearInterval(wait); ${line("WARNING", "Asked to stop")} });`;

/** The app on an index of three repositories. */
async function setup(options: Parameters<typeof adminOn>[1] = {}) {
  const { databaseUrl, pools, close } = await databaseWith("index");
  const empty = content({});
  await fill(
    new IndexStore(pools.index),
    { "acme/pay/a": empty, "acme/web/b": empty, "other/c": empty },
    { "other/c": { provider: "github" } },
  );
  const admin = adminOn(databaseUrl, { job: acme, ...options });
  onTestFinished(async () => {
    await admin.close();
    await close();
  });
  const look = (after = 0) => admin.get<JobView>(`/index/job?after=${after}`);
  return {
    admin,
    databaseUrl,
    pool: pools.index,
    look,
    plan: () => admin.get<JobPlan>("/index/job/plan"),
    start: (dropping = 1) => admin.ask("/index/job", { dropping }),
    ended: async () => {
      await expect.poll(async () => (await look()).state, { timeout: 20_000 }).toBe("ended");
      return look();
    },
  };
}

describe.skipIf(!hasTestDatabase)("what a run would do", () => {
  it("is told with what it would remove", async () => {
    const { plan } = await setup({
      job: { ...acme, AF_CODEBASE_INDEX_GITLAB: "acme !acme/web", AF_CODEBASE_INDEX_MAX: "2" },
    });
    expect(await plan()).toEqual({
      problem: null,
      said: null,
      model: null,
      picked: false,
      atOnce: 2,
      gitlab: { names: ["acme"], except: ["acme/web"], url: "https://gitlab.com" },
      github: { names: [], except: [] },
      kept: { count: 1, older: 1 },
      dropped: { count: 2, first: ["acme/web/b", "other/c"] },
    });
  });

  it("goes by what somebody picked in place of the settings", async () => {
    const { admin, plan, start } = await setup();
    const chosen = {
      gitlab: { names: ["acme"], except: ["acme/web"] },
      github: { names: ["other"], except: [] },
    };
    const saved = await admin.ask("/index/choice", { chosen, seen: null });
    expect(saved).toMatchObject({ status: 200, body: { chosen, by: null } });
    expect(await plan()).toMatchObject({
      picked: true,
      ...chosen,
      kept: { count: 2 },
      dropped: { count: 1, first: ["acme/web/b"] },
    });
    expect((await start(0)).status).toBe(409);
  });

  it("offers what .env names now as what the settings say", async () => {
    const { admin } = await setup();
    expect(await admin.get("/index/choice")).toMatchObject({
      settings: { gitlab: { names: ["acme"] } },
      chosen: null,
    });
  });

  it("is told with what an older version of the analysis read", async () => {
    const { plan, pool } = await setup();
    // The helper of the tests fills the index as the first version did.
    expect(await plan()).toMatchObject({ kept: { count: 2, older: 2 } });
    const read = (slug: string) =>
      pool.query("UPDATE repositories SET version=$1 WHERE slug=$2", [ANALYSIS_VERSION, slug]);
    await read("acme/pay/a");
    expect(await plan()).toMatchObject({ kept: { count: 2, older: 1 } });
    await read("acme/web/b");
    expect(await plan()).toMatchObject({ kept: { count: 2, older: 0 }, dropped: { count: 1 } });
  });

  it("is read from `.env` as it is now, under what the environment says", async () => {
    const cwd = emptyFolder();
    const { plan } = await setup({ cwd, job: {} });
    expect(await plan()).toMatchObject({ problem: "nothing", dropped: { count: 0, first: [] } });
    writeFileSync(join(cwd, ".env"), "AF_CODEBASE_INDEX_GITHUB=other\nAF_CODEBASE_INDEX_MAX=8\n");
    expect(await plan()).toMatchObject({
      problem: null,
      atOnce: 8,
      github: { names: ["other"], except: [] },
      dropped: { count: 2 },
    });
    const job = new Job(loadSettings({}), { env: { AF_CODEBASE_INDEX_GITHUB: "acme" }, cwd });
    expect(job.plan([])).toMatchObject({ github: { names: ["acme"] }, atOnce: 8 });
  });

  it("says what is missing or cannot be read, and never a value that is secret", async () => {
    const planOf = (env: Record<string, string>) =>
      new Job(loadSettings({}), { env, cwd: tmpdir() }).plan([
        { provider: "gitlab", slug: "x/y", version: 1 },
      ]);
    expect(planOf({ AF_CODEBASE_INDEX_GITLAB: "acme" })).toMatchObject({
      problem: "token",
      dropped: { count: 0 },
    });
    const unreadable = planOf({ ...acme, AF_CODEBASE_INDEX_MAX: "many" });
    expect(unreadable).toMatchObject({ problem: "invalid", gitlab: { names: [] } });
    expect(unreadable.said).toContain("AF_CODEBASE_INDEX_MAX");
    expect(JSON.stringify(unreadable) + JSON.stringify(planOf(acme))).not.toContain(TOKEN);
  });

  it("looks around on GitLab with the token of its own, or else with another one", () => {
    const tokens = {
      AF_CODEBASE_INDEX_GITLAB_TOKEN: "index",
      AF_AUTO_REVIEW_GITLAB_TOKEN: "reviews",
      GITLAB_TOKEN: "chats",
    };
    const tokenOf = (area: "index" | "reviews", env: Partial<typeof tokens>) =>
      new Job(loadSettings({}), { env, cwd: tmpdir() }).gitlabAccess(area).token;
    expect([tokenOf("index", tokens), tokenOf("reviews", tokens)]).toEqual(["index", "reviews"]);
    // A setting without a value is as good as none.
    const empty = { AF_CODEBASE_INDEX_GITLAB_TOKEN: "" };
    expect(tokenOf("index", { ...tokens, ...empty })).toBe("reviews");
    expect(tokenOf("reviews", { ...empty, GITLAB_TOKEN: "chats" })).toBe("chats");
    expect(tokenOf("index", empty)).toBeUndefined();
  });

  it("removes nothing from an index that is not there yet", async () => {
    const { databaseUrl, close } = await databaseWith();
    const admin = adminOn(databaseUrl, { job: acme });
    onTestFinished(async () => {
      await admin.close();
      await close();
    });
    expect(await admin.get("/index/job/plan")).toMatchObject({
      kept: { count: 0, older: 0 },
      dropped: { count: 0 },
    });
  });
});

describe.skipIf(!hasTestDatabase)("a run that is started here", () => {
  it("writes to the database of the app, and shows what it says without its secrets", async () => {
    const { start, ended, look, databaseUrl } = await setup({
      env: { AF_CODEBASE_INDEX_DB_SCHEMA: "codebase_index" },
      script: `const { DATABASE_URL, AF_CODEBASE_INDEX_DB_SCHEMA: schema } = process.env;
        console.log(JSON.stringify({ severity: "INFO", message: "Started", schema }));
        ${line("WARNING", "Could not read a repository", { repository: "acme/x", reason: "gone" })}
        console.log("");
        console.error("at " + DATABASE_URL + " with ${TOKEN}");
        process.exitCode = 1;`,
    });
    expect((await look()).state).toBe("idle");
    const started = await start();
    expect(started).toMatchObject({ status: 202, body: { state: "running", exitCode: null } });
    const { lines, ...view } = await ended();
    expect(view).toMatchObject({
      exitCode: 1,
      stopped: false,
      endedAt: expect.any(String) as string,
    });
    expect(lines.sort((a, b) => a.severity.localeCompare(b.severity))).toMatchObject([
      { severity: "ERROR", message: "at [hidden] with [hidden]", fields: {} },
      { severity: "INFO", message: "Started", fields: { schema: "codebase_index" } },
      { severity: "WARNING", fields: { repository: "acme/x", reason: "gone" } },
    ]);
    expect(JSON.stringify(lines)).not.toContain(databaseUrl);
    // The page asks only for what it does not have yet.
    expect((await look(2)).lines.map(({ number }) => number)).toEqual([3]);
  });

  it("resets the index when it is told to, and only then", async () => {
    const { admin, start, ended } = await setup({
      script: `console.log(process.env.AF_CODEBASE_INDEX_RESET_BEFORE ?? "nothing");`,
    });
    await start();
    expect((await ended()).lines[0]!.message).toBe("nothing");
    expect((await admin.ask("/index/job", { dropping: 1, reset: true })).status).toBe(202);
    const before = Date.parse((await ended()).lines[0]!.message);
    expect(Math.abs(before - Date.now())).toBeLessThan(60_000);
  });

  it("ends when it is asked to, and only one goes on at a time", async () => {
    const { admin, start, ended, look } = await setup({
      script: UNTIL_STOPPED + line("INFO", "Reading repositories"),
    });
    await start();
    await expect.poll(async () => (await look()).lines.length).toBe(1);
    expect(() => admin.job.start()).toThrow("still in progress");
    expect(await admin.ask("/index/job/stop", {})).toMatchObject({
      status: 202,
      body: { state: "stopping", stopped: true },
    });
    const { lines, exitCode, stopped } = await ended();
    expect([lines.at(-1)!.message, exitCode, stopped]).toEqual(["Asked to stop", 0, true]);
    // There is nothing to stop any more, and that is no mistake.
    expect((await admin.ask("/index/job/stop", {})).body).toMatchObject({ state: "ended" });
    expect((await start()).status).toBe(202);
    expect((await look()).lines).toEqual([]);
  });

  it("says why there is none, if its process cannot start", async () => {
    const job = new Job(loadSettings({}), { env: acme, command: ["/no/such/program"] });
    job.start();
    await expect.poll(() => job.look().state).toBe("ended");
    expect(job.look()).toMatchObject({
      exitCode: null,
      lines: [{ severity: "ERROR", message: expect.stringContaining("ENOENT") as string }],
    });
  });

  it("keeps the last lines of a long log", async () => {
    const { start, ended } = await setup({
      script: `for (let n = 1; n <= 2100; n++) console.log("line " + n);`,
    });
    await start();
    const { lines } = await ended();
    expect([lines.length, lines[0]!.message, lines.at(-1)!.number]).toEqual([
      2000,
      "line 101",
      2100,
    ]);
  });
});

describe.skipIf(!hasTestDatabase)("the start of a run is refused", () => {
  it("while another one is in progress, wherever that was started", async () => {
    const { pool, start, admin } = await setup();
    await insert(pool, "runs", [{ started_at: new Date(), seen_at: new Date() }]);
    expect(await admin.get<IndexState>("/index")).toMatchObject({
      running: { outcome: "running" },
    });
    expect(await start()).toEqual({
      status: 409,
      body: { message: "Another run is in progress. Wait until it has ended." },
    });
    expect(admin.job.look().state).toBe("idle");
  });

  it("when it would remove more than whoever starts it has seen", async () => {
    const { start, admin } = await setup();
    expect(await start(0)).toEqual({
      status: 409,
      body: {
        message: "This run would remove 1 repository from the index. Look at what it reads again.",
      },
    });
    expect(admin.job.look().state).toBe("idle");
    expect((await start(1)).status).toBe(202);
  });

  it("when the settings do not name anything", async () => {
    const { start, admin } = await setup({ job: {} });
    expect((await start()).status).toBe(409);
    expect(admin.job.look().state).toBe("idle");
  });
});

describe.skipIf(!hasTestDatabase)("the row of a run in the index", () => {
  it("belongs to the process that was started here, and is over with it", async () => {
    const { pool, start, ended, admin, look } = await setup({ script: UNTIL_STOPPED });
    await start();
    // It has written that it began, and is killed before it can write that it ended.
    await insert(pool, "runs", [{ started_at: new Date(), seen_at: new Date() }]);
    const { running } = await admin.get<IndexState>("/index");
    expect((await look()).run).toBe(running!.id);
    await admin.ask("/index/job/stop", {});
    await ended();
    expect(await admin.get("/index")).toMatchObject({ running: null, workingOn: [] });
    // One that was started elsewhere since goes on.
    await insert(pool, "runs", [{ started_at: new Date(), seen_at: new Date() }]);
    expect((await admin.get<IndexState>("/index")).running!.id).not.toBe(running!.id);
  });
});

describe.skipIf(!hasTestDatabase)("a run that is killed", () => {
  it("is not taken for the next one, which can be killed as well", async () => {
    const { pool, start, ended, admin, look } = await setup({ script: UNTIL_STOPPED });
    const runs: string[] = [];
    for (const _ of ["first", "second"]) {
      expect((await start()).status).toBe(202);
      // A page asks before the run has a row of its own.
      expect((await admin.get<IndexState>("/index")).running).toBeNull();
      await insert(pool, "runs", [{ started_at: new Date(), seen_at: new Date() }]);
      runs.push((await admin.get<IndexState>("/index")).running!.id);
      expect((await look()).run).toBe(runs.at(-1));
      await admin.ask("/index/job/stop", {});
      await ended();
      expect((await admin.get<IndexState>("/index")).running).toBeNull();
    }
    expect(new Set(runs).size).toBe(2);
    expect((await start()).status).toBe(202);
  });
});

describe.skipIf(!hasTestDatabase)("the job itself", () => {
  it("runs, and says what it could not do", async () => {
    // GitLab knows no such group.
    const gitlab = createServer((_, response) => response.writeHead(404).end("{}"));
    await new Promise<void>((resolve) => gitlab.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(gitlab.address() as AddressInfo).port}`;
    const { databaseUrl, pools, close } = await databaseWith("index");
    // Nothing of the `.env` on this machine may reach the run.
    const none = { AF_CODEBASE_INDEX_GITHUB: "", AF_CODEBASE_INDEX_MODEL: "" };
    const job = new Job(loadSettings({ DATABASE_URL: databaseUrl }), {
      env: { ...process.env, ...acme, ...none, AF_SCM_GITLAB_URL: url },
    });
    onTestFinished(async () => {
      gitlab.close();
      await job.stop();
      await close();
    });
    job.start();
    await expect.poll(() => job.look().state, { timeout: 40_000, interval: 100 }).toBe("ended");
    const { exitCode, lines } = job.look();
    expect(lines.map(({ message }) => message)).toContain("Could not list repositories");
    expect(exitCode).toBe(1);
    const admin = adminOn(databaseUrl);
    const { rows } = await admin.get<Listed<IndexRun>>("/index/runs");
    expect(rows).toMatchObject([
      { outcome: "partly", listed: 0, problem: expect.stringContaining("acme") as string },
    ]);
    await admin.close();
    expect((await pools.index.query("SELECT FROM repositories")).rowCount).toBe(0);
  }, 60_000);
});

describe("the secrets of the environment", () => {
  it("are taken out of a text, and other settings are not", () => {
    const hide = secretsOf({
      AF_CODEBASE_INDEX_GITLAB_TOKEN: TOKEN,
      SOME_API_KEY: "sk-123456789",
      HOME: "/home/sam",
      DATABASE_URL: "postgres://af:af@db/x",
      SHORT_TOKEN: "abc",
      EMPTY_SECRET: undefined,
      HTTPS_PROXY: "http://sam:open-sesame@proxy:3128",
    });
    expect(hide(`${TOKEN} sk-123456789 /home/sam postgres://af:af@db/x abc`)).toBe(
      "[hidden] [hidden] /home/sam [hidden] abc",
    );
    expect(hide("No answer from http://sam:open-sesame@proxy:3128.")).toBe(
      "No answer from http://sam:[hidden]@proxy:3128.",
    );
  });
});
