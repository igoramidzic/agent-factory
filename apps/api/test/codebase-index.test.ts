import { loadEnv, type HostedRepository, type RepositoryDiscovery } from "@af/core";
import { content, fill, indexDatabase } from "@af/codebase-index/testing";
import { randomBytes } from "node:crypto";
import { IndexStore, migrations } from "@af/codebase-index";
import { createPool, migrate } from "@af/db";
import { letRead } from "@af/db/connection";
import { createEmptyDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { conversationCodebaseIndex, prepareCodebaseIndex } from "../src/codebase-index";

/** A person who may read the repositories whose slugs start like this. */
function person(start: string) {
  const readable = vi.fn((listed: readonly HostedRepository[]) =>
    Promise.resolve(
      listed.map(({ provider, slug }) =>
        slug.startsWith(start) ? { provider, slug, readOnly: true } : undefined,
      ),
    ),
  );
  return { discovery: { readable } as unknown as RepositoryDiscovery, readable };
}

function index(databaseUrl: string, more: Record<string, string> = {}) {
  const warn = vi.fn();
  const made = conversationCodebaseIndex(loadEnv({ DATABASE_URL: databaseUrl, ...more }), warn);
  if (made) onTestFinished(made.close);
  return { open: made?.open, warn };
}

const company = {
  "pay/limits": content(
    { "src/Limits.java": { names: ["LimitService"] } },
    { provides: ["endpoint /limits/v1/check @src/Limits.java:3"] },
  ),
  "pay/transfers": content(
    { "src/Transfers.java": { names: ["Transfers"], text: "LimitService" } },
    { uses: ["endpoint /limits/v1/check @src/Transfers.java:9"] },
  ),
  "hr/payroll": content(
    { "src/Payroll.java": { names: ["Payroll"], text: "LimitService" } },
    { uses: ["endpoint /limits/v1/check @src/Payroll.java:7"] },
  ),
};

describe.skipIf(!hasTestDatabase)("the codebase index of a chat", () => {
  it("answers each person from the repositories that they can read", async () => {
    const { databaseUrl, store } = await indexDatabase();
    await fill(store, company);
    const { open } = index(databaseUrl);
    const seen = async (start: string) => {
      const known = (await open!(person(start).discovery))!;
      const repositories = await known.repositories();
      const slugs = [...repositories.values()].map(({ slug }) => slug).sort();
      const { uses, mentioned } = await known.references("/limits/v1/check");
      const users = uses.links.map(({ repository }) => repositories.get(repository)?.slug);
      const { hits } = await known.search("limit service");
      const limits = [...repositories].find(([, { slug }]) => slug === "pay/limits")?.[0];
      return {
        slugs,
        users,
        mentioned: mentioned.count,
        hits: hits.length,
        dependents: limits && (await known.dependents(limits))!.direct.count,
        described: limits && (await known.describe(limits))!.usedBy.count,
        endpoints: limits && (await known.names(limits, "endpoint"))!.provides.count,
      };
    };
    expect(await seen("pay/")).toMatchObject({
      slugs: ["pay/limits", "pay/transfers"],
      users: ["pay/transfers"],
      hits: 2,
      dependents: 1,
      described: 1,
      endpoints: 1,
    });
    expect(await seen("hr/")).toMatchObject({
      slugs: ["hr/payroll"],
      users: ["hr/payroll"],
      hits: 1,
    });
    expect(await seen("")).toMatchObject({ hits: 3, dependents: 2, described: 2 });
    expect(await seen("nobody/")).toMatchObject({ slugs: [], users: [], hits: 0 });
  });

  it("asks once a turn what the person can read, when it is first needed", async () => {
    const { databaseUrl, store } = await indexDatabase();
    await fill(store, company);
    const { open } = index(databaseUrl);
    const { discovery, readable } = person("pay/");
    const known = (await open!(discovery))!;
    expect(readable).not.toHaveBeenCalled();
    readable.mockRejectedValueOnce(new Error("GitLab is not there"));
    // Not knowing is not the same as nothing.
    await expect(known.search("limit")).rejects.toThrow("GitLab is not there");
    await Promise.all([known.search("limit"), known.references("LimitService")]);
    expect((await known.repositories()).size).toBe(2);
    expect(readable).toHaveBeenCalledTimes(2);
    expect(readable.mock.lastCall![0]).toHaveLength(3);
    // Rights can have changed until the next turn.
    await (await open!(discovery))!.repositories();
    expect(readable).toHaveBeenCalledTimes(3);
  });

  it("is there once the job has filled it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const { databaseUrl, store } = await indexDatabase();
    const { open, warn } = index(databaseUrl);
    const { discovery } = person("");
    expect(await open!(discovery)).toBeUndefined();
    await fill(store, company);
    // It is not looked for at every message.
    expect(await open!(discovery)).toBeUndefined();
    vi.advanceTimersByTime(61_000);
    expect(await open!(discovery)).toBeDefined();
    expect(warn).not.toHaveBeenCalled();
    expect(await open!({} as RepositoryDiscovery)).toBeUndefined();
  });

  it("is quietly missing where the job has never run, and where it is turned off", async () => {
    const { databaseUrl, drop } = await createEmptyDatabase();
    onTestFinished(drop);
    const { open, warn } = index(databaseUrl);
    expect(await open!(person("").discovery)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(index(databaseUrl, { AF_CODEBASE_INDEX: "false" }).open).toBeUndefined();
  });

  it("says once in the log why it cannot be read, and lets chats go on", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const { databaseUrl, pool, store } = await indexDatabase();
    await fill(store, company);
    await pool.query("ALTER TABLE repositories RENAME COLUMN read_at TO other");
    const { open, warn } = index(databaseUrl);
    for (let turn = 0; turn < 2; turn++) {
      expect(await open!(person("").discovery)).toBeUndefined();
      vi.advanceTimersByTime(61_000);
    }
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.lastCall![0]).toContain("read_at");
  });

  it("gets its schema from the chats' user when the job's user may not make one", async () => {
    const { databaseUrl, drop } = await createEmptyDatabase();
    const admin = createPool(databaseUrl);
    const id = randomBytes(6).toString("hex");
    // Named as Cloud SQL names service accounts.
    const users = { chats: `af-chats-${id}@acme.iam`, job: `af-job-${id}@acme.iam` };
    const names = Object.values(users).map((name) => `"${name}"`);
    for (const name of names) await admin.query(`CREATE ROLE ${name} LOGIN PASSWORD 'test'`);
    const database = new URL(databaseUrl).pathname.slice(1);
    await admin.query(`ALTER DATABASE ${database} OWNER TO "${users.chats}"`);
    const urlOf = (user: string) => {
      const url = new URL(databaseUrl);
      url.username = encodeURIComponent(user);
      url.password = "test";
      return url.toString();
    };
    const chats = createPool(urlOf(users.chats));
    const job = createPool(urlOf(users.job), { schema: "codebase_index" });
    onTestFinished(async () => {
      await Promise.all([admin.end(), chats.end(), job.end()]);
      await drop();
      const server = createPool(process.env.TEST_DATABASE_URL!);
      for (const name of names) await server.query(`DROP ROLE ${name}`);
      await server.end();
    });
    const warn = vi.fn();
    const prepare = (writer: string) =>
      prepareCodebaseIndex(
        loadEnv({ DATABASE_URL: databaseUrl, AF_CODEBASE_INDEX_WRITER: writer }),
        chats,
        warn,
      );

    await expect(migrate(job, migrations)).rejects.toThrow("permission denied for database");
    // Several instances of the service start at once, and again later.
    await Promise.all([prepare(users.job), prepare(users.job)]);
    expect(warn).not.toHaveBeenCalled();
    const { open, warn: unread } = index(urlOf(users.chats));
    expect(await open!(person("pay/").discovery)).toBeUndefined();
    expect(unread).not.toHaveBeenCalled();

    await migrate(job, migrations);
    await letRead(job, [users.chats]);
    await prepare(users.job);
    expect(warn).not.toHaveBeenCalled();
    await fill(new IndexStore(job), company);
    const later = index(urlOf(users.chats));
    const known = (await later.open!(person("pay/").discovery))!;
    expect((await known.repositories()).size).toBe(2);
    await expect(job.query("CREATE SCHEMA elsewhere")).rejects.toThrow("permission denied");

    // The chats start all the same.
    await prepare("nobody-" + id);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("does not exist"));
  });
});
